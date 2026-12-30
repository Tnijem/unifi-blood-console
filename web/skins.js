/**
 * Console skin registry — shared by the pre-paint boot script (inlined subset),
 * app.js, and Node tests. Keep ROBBIE_LABEL in one place; id stays "robbie".
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.UniFiSkins = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** Display label for the third skin — rename here only. */
  const ROBBIE_LABEL = 'Robbie';

  const DEFAULT_SKIN = 'hifi';

  const SKINS = [
    { id: 'unifi', label: 'UniFi' },
    { id: 'hifi', label: 'HiFi' },
    { id: 'robbie', label: ROBBIE_LABEL },
  ];

  const SKIN_IDS = SKINS.map((s) => s.id);

  function isSkinId(v) {
    return SKIN_IDS.indexOf(String(v || '')) !== -1;
  }

  /** Unknown / empty values fall back to DEFAULT_SKIN (HiFi). */
  function normalizeSkin(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return isSkinId(s) ? s : DEFAULT_SKIN;
  }

  function skinLabel(id) {
    const found = SKINS.find((s) => s.id === normalizeSkin(id));
    return found ? found.label : SKINS.find((s) => s.id === DEFAULT_SKIN).label;
  }

  function isHifi(id) {
    return normalizeSkin(id) === 'hifi';
  }

  function isRobbie(id) {
    return normalizeSkin(id) === 'robbie';
  }

  return {
    ROBBIE_LABEL,
    DEFAULT_SKIN,
    SKINS,
    SKIN_IDS,
    isSkinId,
    normalizeSkin,
    skinLabel,
    isHifi,
    isRobbie,
  };
});
