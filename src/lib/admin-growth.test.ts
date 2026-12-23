import { describe, expect, it } from 'vitest';
import { commercialChannels, observedEvent, summarizePlay } from './admin-growth';

const now = Date.parse('2026-12-23T09:00:00Z');
const real = {commercialStatus:'reale', dataEmissione:'2026-12-22', dataScadenza:'2027-01-22', piano:'mensile'};

describe('dashboard growth aggregates', () => {
  it('does not turn a missing archive into zero sales', () => {
    expect(commercialChannels(null, now)).toBeNull();
  });
  it('separates Play, PayPal and unknown and excludes tests', () => {
    expect(commercialChannels([
      {...real, fonte:'play'},
      {...real, fonte:'paypal', piano:'singolo', usato:true},
      {...real, fonte:'play', dataScadenza:'2026-10-01', dataEmissione:'2026-10-01'},
      {...real, fonte:'play', commercialStatus:'test'},
      {...real, commercialStatus:'admin'},
      {...real, paypalOrderId:'synthetic-order'},
      {...real, dataEmissione:'2026-12-24'},
    ], now)).toEqual({
      play:{records:2,last30Days:1,usableByRecord:1},
      paypal:{records:2,last30Days:2,usableByRecord:1},
      unknown:{records:1,last30Days:0,usableByRecord:1},
    });
  });
  it('reports the difference, not retention', () => {
    expect(summarizePlay([
      {giorno:'2026-12-17',nuove:3,disinstall:9},
      {giorno:'2026-12-18',nuove:5,disinstall:11},
    ],false)).toEqual({installs:8,removals:20,difference:-12,firstDay:'2026-12-17',lastDay:'2026-12-18',daysReported:2});
    expect(summarizePlay([],false)).toBeNull();
    expect(summarizePlay([{giorno:'x',nuove:NaN,disinstall:0}],false)).toBeNull();
  });
  it('keeps unobserved events separate from evidence', () => {
    expect(observedEvent(null,'x')).toBeNull();
    expect(observedEvent([{evento:'x',eventi:0,utenti:0}],'x')).toBeNull();
    expect(observedEvent([{evento:'x',eventi:3,utenti:2}],'x')).toEqual({users:2,events:3});
  });
});
