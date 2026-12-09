#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Adafruit_INA219.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Preferences.h>
#include <math.h>
#include "secrets.h"

// ---------- Existing ESP32 wiring ----------
constexpr int SDA_PIN  = 21;
constexpr int SCL_PIN  = 22;
constexpr int TEMP_PIN = 4;
constexpr int ENA_PIN  = 33;
constexpr int IN1_PIN  = 25;
constexpr int IN2_PIN  = 26;

constexpr uint8_t INA_ADDR = 0x40;
constexpr uint8_t MPU_ADDR = 0x68;  // Bus address. Your chip ID is 0x70.

constexpr uint32_t SAMPLE_US = 10000;  // Target 100 motion samples/s
constexpr uint32_t REPORT_MS = 1000;
constexpr uint32_t POST_MS   = 2000;
constexpr uint32_t RETRY_MS  = 2000;

Adafruit_INA219 ina(INA_ADDR);
OneWire oneWire(TEMP_PIN);
DallasTemperature probe(&oneWire);
Preferences prefs;

uint32_t bootId = 0;
uint32_t packetId = 0;
String pending;

bool motorOn = false;
bool inaReady = false;
bool mpuReady = false;
uint8_t chipId = 0;
uint8_t failedReg = 0;
const char *mpuError = "starting";

float temperatureC = DEVICE_DISCONNECTED_C;
float accel[3] = {};
float gyro[3] = {};
float meanAccel[3] = {};
float sumSquared = 0;

unsigned samples = 0;
unsigned missed = 0;
unsigned recovered = 0;
unsigned consecutiveFailures = 0;
bool clipped = false;

uint32_t lastSampleUs = 0;
uint32_t lastReportMs = 0;
uint32_t lastPostMs = 0;
uint32_t lastRetryMs = 0;
uint32_t tempRequestMs = 0;
uint32_t reportNumber = 0;

// ---------- I2C and motion sensor ----------
bool readBytes(uint8_t address, uint8_t reg, uint8_t *data, size_t count) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(address, count) != count) return false;

  for (size_t i = 0; i < count; ++i) {
    data[i] = Wire.read();
  }
  return true;
}

bool configureRegister(uint8_t reg, uint8_t value, uint8_t mask) {
  failedReg = reg;
  for (int attempt = 0; attempt < 3; ++attempt) {
    Wire.beginTransmission(MPU_ADDR);
    Wire.write(reg);
    Wire.write(value);

    if (Wire.endTransmission() != 0) {
      mpuError = "configuration write failed";
    } else {
      delay(reg == 0x6B ? 50 : 3);
      uint8_t actual = 0;
      if (!readBytes(MPU_ADDR, reg, &actual, 1)) {
        mpuError = "configuration read-back failed";
      } else if ((actual & mask) == (value & mask)) {
        return true;
      } else {
        mpuError = "configuration mismatch";
      }
    }
    delay(5);
  }
  return false;
}

bool startMPU() {
  failedReg = 0x75;
  if (!readBytes(MPU_ADDR, 0x75, &chipId, 1)) {
    mpuError = "chip ID read failed";
    return false;
  }
  if (chipId != 0x70 && chipId != 0x68) {
    mpuError = "unexpected chip ID";
    return false;
  }

  if (!configureRegister(0x6B, 0x01, 0x7F)) return false; // Wake up
  if (!configureRegister(0x6C, 0x00, 0x3F)) return false; // All axes enabled
  if (!configureRegister(0x1A, 0x04, 0x07)) return false; // Low-pass filter
  if (!configureRegister(0x19, 0x09, 0xFF)) return false; // 100 Hz
  if (!configureRegister(0x1B, 0x00, 0xF8)) return false; // Gyro +/-250 deg/s
  if (!configureRegister(0x1C, 0x08, 0xF8)) return false; // Accel +/-4 g

  if (chipId == 0x70) {
    if (!configureRegister(0x1D, 0x04, 0x0F)) return false;
  }

  delay(40);
  consecutiveFailures = 0;
  return true;
}

int16_t signedWord(const uint8_t *p) {
  return (int16_t)(((uint16_t)p[0] << 8) | p[1]);
}

void clearWindow() {
  samples = 0;
  missed = 0;
  recovered = 0;
  clipped = false;
  sumSquared = 0;
  for (int i = 0; i < 3; ++i) meanAccel[i] = 0;
}

void sampleMotion() {
  uint8_t frame[14];

  if (!readBytes(MPU_ADDR, 0x3B, frame, sizeof(frame))) {
    delayMicroseconds(300);
    if (!readBytes(MPU_ADDR, 0x3B, frame, sizeof(frame))) {
      ++missed;
      ++consecutiveFailures;
      if (consecutiveFailures >= 3) {
        failedReg = 0x3B;
        mpuError = "motion frame read failed";
        mpuReady = false;
        lastRetryMs = millis();
      }
      return;
    }
    ++recovered;
  }

  consecutiveFailures = 0;
  ++samples;

  for (int axis = 0; axis < 3; ++axis) {
    int rawAccel = signedWord(frame + 2 * axis);
    int rawGyro = signedWord(frame + 8 + 2 * axis);
    if (rawAccel <= -32760 || rawAccel >= 32760) clipped = true;

    accel[axis] = rawAccel * (9.80665f / 8192.0f);
    gyro[axis] = rawGyro / 131.0f;

    // Subtract each axis's steady component over this report window.
    float delta = accel[axis] - meanAccel[axis];
    meanAccel[axis] += delta / samples;
    sumSquared += delta * (accel[axis] - meanAccel[axis]);
  }
}

// ---------- Motor and reports ----------
void handleMotorCommand() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c != 'F' && c != 'f' && c != 'S' && c != 's') continue;

    bool requestedOn = (c == 'F' || c == 'f');
    if (requestedOn != motorOn) {
      motorOn = requestedOn;
      digitalWrite(ENA_PIN, motorOn ? HIGH : LOW);
      prefs.begin("relay", false);
      prefs.putBool("motor", motorOn);
      prefs.end();
      clearWindow();  // Keep OFF and FORWARD samples in separate reports.
      lastReportMs = millis();
    }
    Serial.printf("Motor command accepted: %s\n", motorOn ? "FORWARD" : "OFF");
  }
}

bool readElectrical(float &loadV, float &sourceV, float &currentMA, float &powerMW) {
  uint8_t config[2];
  if (!inaReady || !readBytes(INA_ADDR, 0x00, config, sizeof(config))) {
    inaReady = false;
    return false;
  }

  loadV = ina.getBusVoltage_V();
  sourceV = loadV + ina.getShuntVoltage_mV() / 1000.0f;
  currentMA = ina.getCurrent_mA();
  powerMW = ina.getPower_mW();

  if (!isfinite(loadV) || !isfinite(currentMA) || loadV < 0.0f || loadV > 32.0f || currentMA < -2.0f || currentMA > 3200.0f) {
    return false;
  }
  return true;
}

String buildTelemetryJson(bool hasIna, float loadV, float currentMA, float powerMW, bool hasTemp, bool hasMotion, float rms) {
  JsonDocument packet;
  packet["machine_id"] = "M-001";
  packet["device_id"] = "ESP32-001";
  packet["sequence_id"] = (uint64_t(bootId) << 32) | packetId++;

  if (hasIna) {
    float clampedMA = fmaxf(0.0f, currentMA);
    packet["voltage_v"] = loadV;
    packet["current_ma"] = clampedMA;
    if (isfinite(powerMW) && powerMW >= -1.0f) {
      packet["power_w"] = fmaxf(0.0f, powerMW / 1000.0f);
    }
  }
  if (hasTemp) {
    packet["temperature_c"] = temperatureC;
  }
  if (hasMotion) {
    packet["acceleration_x"] = meanAccel[0];
    packet["acceleration_y"] = meanAccel[1];
    packet["acceleration_z"] = meanAccel[2];
    packet["vibration_rms"] = rms;
  }

  packet["sensor_status"]["ina219"] = hasIna;
  packet["sensor_status"]["mpu6050"] = hasMotion;
  packet["sensor_status"]["ds18b20"] = hasTemp;

  String json;
  serializeJson(packet, json);
  return json;
}

void printAndQueueReport(bool queuePacket) {
  float loadV = 0, sourceV = 0, currentMA = 0, powerMW = 0;
  bool hasIna = readElectrical(loadV, sourceV, currentMA, powerMW);
  bool hasTemp = (temperatureC != DEVICE_DISCONNECTED_C && temperatureC != 85.0f && isfinite(temperatureC) && temperatureC >= -55.0f && temperatureC <= 125.0f);
  bool hasMotion = (mpuReady && samples >= 2 && !clipped);
  float rms = hasMotion ? sqrtf(fmaxf(0.0f, sumSquared / samples)) : 0.0f;

  Serial.printf("\n========== REPORT %lu ==========\n",
                (unsigned long)++reportNumber);
  Serial.printf("Motor command | %s\n", motorOn ? "FORWARD" : "OFF");

  if (!hasIna) {
    Serial.println("Electrical    | INA219 communication failed");
  } else {
    Serial.printf("Voltage       | Load %.3f V | Source %.3f V\n", loadV, sourceV);
    Serial.printf("Electrical    | Current %.2f mA | Power %.2f mW\n",
                  currentMA, powerMW);
  }

  if (!hasTemp) {
    Serial.println("Temperature   | DS18B20 read failed");
  } else {
    Serial.printf("Temperature   | %.2f C\n", temperatureC);
  }

  Serial.printf("Motion reads  | Valid %u | Missed %u | Recovered %u\n",
                samples, missed, recovered);

  if (!mpuReady) {
    Serial.printf("Motion        | %s at 0x%02X | retry pending\n",
                  mpuError, failedReg);
  } else if (samples < 2) {
    Serial.println("Motion        | Waiting for fresh samples");
  } else {
    Serial.printf("Motion        | MPU OK | ID 0x%02X\n", chipId);
    Serial.printf("Accel m/s^2   | X %8.3f | Y %8.3f | Z %8.3f\n",
                  accel[0], accel[1], accel[2]);
    Serial.printf("Gyro deg/s    | X %8.3f | Y %8.3f | Z %8.3f\n",
                  gyro[0], gyro[1], gyro[2]);

    if (clipped) {
      Serial.println("Vibration     | CLIPPED: acceleration reached +/-4 g");
    } else {
      Serial.printf("Vibration     | %.4f m/s^2 RMS\n", rms);
    }
  }

  if (queuePacket && pending.isEmpty()) {
    pending = buildTelemetryJson(hasIna, loadV, currentMA, powerMW, hasTemp, hasMotion, rms);
  }

  clearWindow();
}

void sendTelemetry() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Telemetry     | WiFi disconnected");
    return;
  }
  if (pending.isEmpty()) return;

  HTTPClient http;
  http.begin(INGEST_URL);
  http.setTimeout(1500);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", DEVICE_API_KEY);
  int code = http.POST(pending);
  http.end();

  if ((code >= 200 && code < 300) || code == 422 || code == 409) {
    pending = "";
  }
  Serial.printf("Telemetry     | HTTP %d | IP %s\n", code, WiFi.localIP().toString().c_str());

  // Reset motion window after blocking HTTP call so next RMS window stays clean.
  clearWindow();
  lastSampleUs = micros();
}

void setup() {
  pinMode(ENA_PIN, OUTPUT);
  digitalWrite(ENA_PIN, LOW);
  pinMode(IN1_PIN, OUTPUT);
  pinMode(IN2_PIN, OUTPUT);
  digitalWrite(IN1_PIN, HIGH);
  digitalWrite(IN2_PIN, LOW);

  Serial.begin(115200);
  Wire.begin(SDA_PIN, SCL_PIN, 100000);
  Wire.setTimeOut(30);
  delay(100);

  inaReady = ina.begin(&Wire);
  mpuReady = startMPU();

  probe.begin();
  probe.setWaitForConversion(false);
  probe.requestTemperatures();
  tempRequestMs = millis();

  prefs.begin("relay", false);
  bootId = prefs.getUInt("boot", 0) + 1;
  prefs.putUInt("boot", bootId);
  motorOn = prefs.getBool("motor", false);
  prefs.end();
  digitalWrite(ENA_PIN, motorOn ? HIGH : LOW);

  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  lastReportMs = lastPostMs = lastRetryMs = millis();
  lastSampleUs = micros();
  Serial.println("\nMachine monitor ready. Send F to run or S to stop.");
}

void loop() {
  handleMotorCommand();

  uint32_t nowUs = micros();
  if (mpuReady && nowUs - lastSampleUs >= SAMPLE_US) {
    lastSampleUs = nowUs;
    sampleMotion();
  }

  if (millis() - tempRequestMs >= 800) {
    temperatureC = probe.getTempCByIndex(0);
    probe.requestTemperatures();
    tempRequestMs = millis();
  }

  uint32_t nowMs = millis();
  if (nowMs - lastReportMs >= REPORT_MS) {
    lastReportMs = nowMs;
    bool dueForPost = (nowMs - lastPostMs >= POST_MS);
    printAndQueueReport(dueForPost);
    if (dueForPost) {
      lastPostMs = nowMs;
      sendTelemetry();
    }
  }

  if (millis() - lastRetryMs >= RETRY_MS) {
    lastRetryMs = millis();
    if (!mpuReady) mpuReady = startMPU();
    if (!inaReady) inaReady = ina.begin(&Wire);
  }
}
