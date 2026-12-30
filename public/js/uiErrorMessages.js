/**
 * Single-responsibility client helper: Japanese Error Message Localizer.
 *
 * Maps known English domain/command error strings to polite Japanese messages
 * for display inside `#app` banners and the Parent Hub drawer.
 */

export function localizeErrorMessageJa(rawMsg) {
  const msg = typeof rawMsg === 'string' ? rawMsg.trim() : '';
  if (!msg) return 'うまく できませんでした。もういちど ためしてください。';
  // Match known English error patterns BEFORE Japanese passthrough so mixed
  // strings such as "Unknown command: かんじ" still localize cleanly.
  if (/^Grade must be an integer between 1 and 6/i.test(msg)) {
    return '学年は 1〜6 の整数でえらんでください。';
  }
  if (/^sessionOrder must be one of:/i.test(msg)) {
    return '学習のじゅんばんの指定が正しくありません。';
  }
  if (/^companionMode must be one of:/i.test(msg)) {
    return 'なかまの指定が正しくありません。';
  }
  if (/^Unknown command:/i.test(msg)) {
    return 'この操作はできません。';
  }
  const dailyLimit = msg.match(/^Daily session limit reached \((\d+)\/(\d+)\)/i);
  if (dailyLimit) {
    return `きょうの れんしゅう（${dailyLimit[2]}かい）は ぜんぶ おわったよ！また あした がんばろう！`;
  }
  if (/^Daily session limit reached/i.test(msg)) {
    return 'きょうの れんしゅうは ぜんぶ おわったよ！また あした がんばろう！';
  }
  if (/^Selected reward was not found/i.test(msg)) {
    return 'えらんだごほうびが見つかりませんでした。';
  }
  const notEnough = msg.match(/^Not enough coins \(need (\d+), have (\d+)\)/i);
  if (notEnough) {
    return `コインが足りません（必要：${notEnough[1]}まい・いま：${notEnough[2]}まい）。`;
  }
  const catalogFull = msg.match(/^Reward catalog is full \(max (\d+) items\)/i);
  if (catalogFull) {
    return `ごほうびの登録上限（最大${catalogFull[1]}こ）にたっしています。`;
  }
  if (/^Reward title is required/i.test(msg)) {
    return 'ごほうびのなまえを入力してください。';
  }
  if (/^Reward coin cost must be an integer between 1 and 9999/i.test(msg)) {
    return 'コイン数は 1〜9999 の整数で入力してください。';
  }
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(msg)) return msg;
  return 'うまく できませんでした。もういちど ためしてください。';
}
