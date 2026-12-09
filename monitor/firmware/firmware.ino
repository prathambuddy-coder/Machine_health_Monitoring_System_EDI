#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Adafruit_INA219.h>
#include <Adafruit_MPU6050.h>
#include <DallasTemperature.h>
#include <OneWire.h>
#include <Preferences.h>
#include "secrets.h"

Adafruit_INA219 ina;
Adafruit_MPU6050 mpu;
OneWire oneWire(4);
DallasTemperature thermal(&oneWire);
Preferences prefs;
uint32_t bootId, packetId;
bool hasIna, hasMpu;
String pending;

void setup() {
  Serial.begin(115200);
  Wire.begin();
  hasIna = ina.begin();
  hasMpu = mpu.begin();
  thermal.begin();
  prefs.begin("relay", false);
  bootId = prefs.getUInt("boot", 0) + 1;
  prefs.putUInt("boot", bootId);
  prefs.end();
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

String measure() {
  JsonDocument packet;
  packet["machine_id"] = "M-001";
  packet["device_id"] = "ESP32-001";
  packet["sequence_id"] = (uint64_t(bootId) << 32) | packetId++;
  if (!hasIna) hasIna = ina.begin();
  if (hasIna) {
    float v = ina.getBusVoltage_V(), ma = ina.getCurrent_mA();
    hasIna = Wire.requestFrom(uint8_t(0x40), uint8_t(2)) == 2 && isfinite(v) && isfinite(ma) && ma >= 0;
    if (hasIna) { packet["voltage_v"] = v; packet["current_ma"] = ma; }
  }
  if (!hasMpu) hasMpu = mpu.begin();
  if (hasMpu) {
    const int count = 64;
    double mean[3] = {}, m2[3] = {};
    for (int i = 1; i <= count; ++i) {
      sensors_event_t a, gyro, temp;
      if (!mpu.getEvent(&a,&gyro,&temp) || Wire.requestFrom(uint8_t(0x68),uint8_t(1)) != 1) { hasMpu=false; break; }
      float axis[] = {a.acceleration.x, a.acceleration.y, a.acceleration.z};
      for (int j=0;j<3;++j) {
        double delta=axis[j]-mean[j];
        mean[j]+=delta/i;
        m2[j]+=delta*(axis[j]-mean[j]);
      }
      delay(5);
    }
    if (hasMpu) {
      packet["acceleration_x"]=mean[0]; packet["acceleration_y"]=mean[1]; packet["acceleration_z"]=mean[2];
      packet["vibration_rms"]=sqrt((m2[0]+m2[1]+m2[2])/count);
    }
  }
  thermal.requestTemperatures();
  float surface=thermal.getTempCByIndex(0);
  bool hasTemp=surface!=DEVICE_DISCONNECTED_C && surface!=85 && isfinite(surface);
  if (hasTemp) packet["temperature_c"]=surface;
  packet["sensor_status"]["ina219"]=hasIna;
  packet["sensor_status"]["mpu6050"]=hasMpu;
  packet["sensor_status"]["ds18b20"]=hasTemp;
  String json;
  serializeJson(packet,json);
  return json;
}

void loop() {
  if (WiFi.status()==WL_CONNECTED) {
    if (pending.isEmpty()) pending=measure();
    HTTPClient http;
    http.begin(INGEST_URL);
    http.setTimeout(3000);
    http.addHeader("Content-Type","application/json");
    http.addHeader("X-API-Key",DEVICE_API_KEY);
    int code=http.POST(pending);
    http.end();
    if ((code>=200 && code<300) || code==422 || code==409) pending="";
    Serial.printf("Telemetry HTTP %d\n",code);
  }
  delay(3000);
}

