// [CUSTOM- 2026-12-17] webview 端语言状态与翻译：词典来自宿主/客户端共用的 uiLanguage.ts。
// 默认英文（en）；未调用 setLanguage 或未知值时所有 t() 原样返回英文原文。
import { UI_TEXT_ZH } from '../../uiLanguage';

function buildI18nClient(): string {
  return `
(function (NS) {
  'use strict';

  var ZH = __VAC_UI_TEXT_ZH__;
  var current = 'en';

  function normalize(value) {
    return value === 'zh' ? 'zh' : 'en';
  }

  function setLanguage(value) {
    current = normalize(value);
  }

  function language() {
    return current;
  }

  function t(text, vars) {
    if (typeof text !== 'string') { return text; }
    var out = text;
    if (current === 'zh' && Object.prototype.hasOwnProperty.call(ZH, text)) {
      out = ZH[text];
    }
    if (vars) {
      for (var key in vars) {
        if (Object.prototype.hasOwnProperty.call(vars, key)) {
          out = out.split('{' + key + '}').join(String(vars[key]));
        }
      }
    }
    return out;
  }

  NS.i18n = {
    language: language,
    setLanguage: setLanguage,
    t: t
  };
})(window.__vac = window.__vac || {});
`;
}

export const i18nClient = buildI18nClient().split('__VAC_UI_TEXT_ZH__').join(JSON.stringify(UI_TEXT_ZH));
