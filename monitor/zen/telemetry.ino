#include <Wire.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Adafruit_INA219.h>

OneWire oneWire(4);
DallasTemperature temperature(&oneWire);
Adafruit_INA219 ina;

int axisReading() {
  int value = (Wire.read() << 8) | Wire.read();
  if (value > 32767) value -= 65536;
  return value;
}

void setup() {
  Serial.begin(115200);
  pinMode(33, OUTPUT);
  pinMode(25, OUTPUT);
  pinMode(26, OUTPUT);
  digitalWrite(25, HIGH);
  digitalWrite(26, LOW);
  Wire.begin(21, 22);
  temperature.begin();
  Wire.beginTransmission(0x68);
  Wire.write(0x6B);
  Wire.write(0);
  Wire.endTransmission();
}

void loop() {
  unsigned long t = millis();
  digitalWrite(33, (t / 5000) % 2 == 0 ? HIGH : LOW);
  bool electrical = ina.begin();
  float current = ina.getCurrent_mA();
  float volts = ina.getBusVoltage_V();
  temperature.requestTemperatures();
  float surface = temperature.getTempCByIndex(0);
  float sx=0, sy=0, sz=0, sumSquares=0;
  int n=0;
  for (int i=0; i<16; i++) {
    Wire.beginTransmission(0x68);
    Wire.write(0x3B);
    if (Wire.endTransmission(false)==0 && Wire.requestFrom(0x68,6)==6) {
      float x=axisReading()*9.80665/16384.0;
      float y=axisReading()*9.80665/16384.0;
      float z=axisReading()*9.80665/16384.0;
      sx+=x; sy+=y; sz+=z; sumSquares+=x*x+y*y+z*z; n++;
    }
    delay(10);
  }
  float rms=0;
  if (n==16) {
    sx/=n; sy/=n; sz/=n;
    rms=sqrt(max(0.0,sumSquares/n-sx*sx-sy*sy-sz*sz));
  }
  Serial.printf("RELAY,%lu,%d,%.4f,%.3f,%.3f,%d,%.4f,%.4f,%.4f,%.5f\n",t,electrical,volts,current,surface,n,sx,sy,sz,rms);
  delay(700);
}
