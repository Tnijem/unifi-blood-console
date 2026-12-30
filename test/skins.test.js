'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const skins = require('../web/skins.js');

describe('skin registry', () => {
  it('defaults unknown values to HiFi', () => {
    assert.equal(skins.DEFAULT_SKIN, 'hifi');
    assert.equal(skins.normalizeSkin(''), 'hifi');
    assert.equal(skins.normalizeSkin('ops'), 'hifi');
    assert.equal(skins.normalizeSkin('dark'), 'hifi');
    assert.equal(skins.normalizeSkin(null), 'hifi');
  });

  it('accepts unifi, hifi, robbie', () => {
    assert.equal(skins.normalizeSkin('unifi'), 'unifi');
    assert.equal(skins.normalizeSkin('HIFI'), 'hifi');
    assert.equal(skins.normalizeSkin('robbie'), 'robbie');
  });

  it('exposes Robbie label in one constant', () => {
    assert.equal(skins.ROBBIE_LABEL, 'Robbie');
    assert.equal(skins.skinLabel('robbie'), 'Robbie');
    const ids = skins.SKINS.map((s) => s.id).sort();
    assert.deepEqual(ids, ['hifi', 'robbie', 'unifi']);
  });

  it('leaves no ops skin id', () => {
    assert.equal(skins.isSkinId('ops'), false);
    assert.ok(!skins.SKIN_IDS.includes('ops'));
  });
});
