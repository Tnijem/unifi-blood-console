'use strict';

function unavailable(reason) {
  return { available: false, reason: String(reason || 'unavailable') };
}

function available(value) {
  return { available: true, value };
}

function metricOrUnavailable(value, reason) {
  if (value === null || value === undefined || value === '') {
    return unavailable(reason);
  }
  if (typeof value === 'number' && Number.isNaN(value)) {
    return unavailable(reason);
  }
  return available(value);
}

module.exports = { unavailable, available, metricOrUnavailable };
