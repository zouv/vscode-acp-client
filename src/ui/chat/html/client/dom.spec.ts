import { describe, expect, it } from 'vitest';
import { domClient } from './dom';

function createClient() {
  const window: Record<string, any> = {};
  new Function('window', domClient)(window);
  return window.__vac.dom as {
    textMatches(query: string, values: Array<string | null | undefined>): boolean;
  };
}

describe('list search matching', () => {
  it('is case-insensitive and requires every whitespace-separated token', () => {
    const dom = createClient();
    expect(dom.textMatches('DESK', ['desk-box'])).toBe(true);
    expect(dom.textMatches('desk box', ['desk-box'])).toBe(true);
    expect(dom.textMatches('desk nope', ['desk-box'])).toBe(false);
  });

  // [CUSTOM- 2026-12-02] 用户要求：搜 'deskbox' 要能命中 'desk-box'（目录名 / 会话标题
  // 里的 - _ . 与空格对搜索词透明）。
  it('ignores word separators on either side', () => {
    const dom = createClient();
    expect(dom.textMatches('deskbox', ['desk-box'])).toBe(true);
    expect(dom.textMatches('deskbox', ['D:/work/desk_box'])).toBe(true);
    expect(dom.textMatches('deskbox', ['desk.box'])).toBe(true);
    expect(dom.textMatches('desk-box', ['deskbox'])).toBe(true);
    expect(dom.textMatches('Desk Box', ['desk-box'])).toBe(true);
    // 分隔符归一与大小写折叠同一条路：值里的字母可能大写。
    expect(dom.textMatches('deskbox', ['Desk-Box'])).toBe(true);
  });

  it('still rejects values that genuinely do not contain the token', () => {
    const dom = createClient();
    expect(dom.textMatches('deskbox', ['desk'])).toBe(false);
    expect(dom.textMatches('deskbox', ['box'])).toBe(false);
    expect(dom.textMatches('deskbox', [null, undefined, ''])).toBe(false);
  });

  // [CUSTOM- 2026-12-02] 按顺序跳字：'deehar' 命中 'Deepseek-harness'。
  it('accepts a gap-tolerant subsequence', () => {
    const dom = createClient();
    expect(dom.textMatches('deehar', ['Deepseek-harness'])).toBe(true);
    expect(dom.textMatches('dsh', ['Deepseek-harness'])).toBe(true);
    expect(dom.textMatches('deehar', ['C:/work/Deepseek-harness'])).toBe(true);
    // 顺序不能颠倒。
    expect(dom.textMatches('harde', ['Deepseek-harness'])).toBe(false);
  });

  it('does not fire the subsequence pass for one- or two-character tokens', () => {
    const dom = createClient();
    // 'dz' 是 'desk' 的子序列，但两字符太短，容易把所有东西都搜出来。
    expect(dom.textMatches('dz', ['desk'])).toBe(false);
  });

  it('matches across any one of the supplied values', () => {
    const dom = createClient();
    expect(dom.textMatches('proj', ['A title', 'C:/work/proj'])).toBe(true);
    expect(dom.textMatches('title proj', ['A title', 'C:/work/proj'])).toBe(true);
  });
});
