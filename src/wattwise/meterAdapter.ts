/** Smart Meter Adapter Layer — Architecture ready for real IoT meter integration. */

import { appendLiveReading } from './dataGenerator';
import type { EnergyReading, MeterHealth, MeterMode, WattWiseSettings } from './types';

function nowTimestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export interface SmartMeterAdapter {
  modeName(): MeterMode;
  healthCheck(): MeterHealth;
  fetchNextReading(
    existingRecords: EnergyReading[],
    anomalyScenario?: string | null,
  ): { updated: EnergyReading[]; reading: EnergyReading };
}

class SimulatedMeterAdapter implements SmartMeterAdapter {
  constructor(private deviceId = 'WW-METER-MAIN-01') {}

  modeName(): MeterMode {
    return 'simulated';
  }

  healthCheck(): MeterHealth {
    return {
      status: 'online',
      mode: 'simulated',
      device_id: this.deviceId,
      protocol: 'Built-in Sample Meter Feed',
      latency_ms: 2,
      message: 'Streaming 5 sub-metered building zones using built-in sample data.',
      checked_at: nowTimestamp(),
    };
  }

  fetchNextReading(existingRecords: EnergyReading[], anomalyScenario: string | null = null) {
    return appendLiveReading(existingRecords, anomalyScenario, 1.15, 'simulated_live');
  }
}

class RESTMeterAdapter implements SmartMeterAdapter {
  constructor(
    private endpointUrl: string,
    private deviceId = 'WW-METER-MAIN-01',
  ) {}

  modeName(): MeterMode {
    return 'rest';
  }

  healthCheck(): MeterHealth {
    return {
      status: 'standby',
      mode: 'rest',
      device_id: this.deviceId,
      endpoint: this.endpointUrl,
      protocol: 'HTTP/REST JSON Polling',
      message:
        'REST gateway configured. Provide a CORS-enabled meter endpoint URL and token to stream live meter readings.',
      checked_at: nowTimestamp(),
    };
  }

  fetchNextReading(existingRecords: EnergyReading[], anomalyScenario: string | null = null) {
    return appendLiveReading(existingRecords, anomalyScenario, 1.15, 'rest_fallback_sim');
  }
}

class MQTTMeterAdapter implements SmartMeterAdapter {
  constructor(
    private broker: string,
    private topic: string,
    private deviceId = 'WW-METER-MAIN-01',
  ) {}

  modeName(): MeterMode {
    return 'mqtt';
  }

  healthCheck(): MeterHealth {
    return {
      status: 'standby',
      mode: 'mqtt',
      device_id: this.deviceId,
      broker: this.broker,
      topic: this.topic,
      protocol: 'MQTT over WebSockets',
      message: `MQTT topic '${this.topic}' configured. Connect a WebSocket-enabled broker to stream live CT clamp readings.`,
      checked_at: nowTimestamp(),
    };
  }

  fetchNextReading(existingRecords: EnergyReading[], anomalyScenario: string | null = null) {
    return appendLiveReading(existingRecords, anomalyScenario, 1.15, 'mqtt_fallback_sim');
  }
}

export function createMeterAdapter(settings: WattWiseSettings): SmartMeterAdapter {
  const sm = settings.smart_meter;
  const deviceId = sm.device_id || 'WW-METER-MAIN-01';
  if (sm.mode === 'rest') {
    return new RESTMeterAdapter(sm.endpoint_url || '', deviceId);
  }
  if (sm.mode === 'mqtt') {
    return new MQTTMeterAdapter(sm.mqtt_broker || '', sm.mqtt_topic || 'wattwise/power', deviceId);
  }
  return new SimulatedMeterAdapter(deviceId);
}
