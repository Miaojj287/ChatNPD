const messages = Object.freeze({
  en: Object.freeze({
    default_branch_unavailable: Object.freeze({
      title: 'No comparison base is available',
      description: 'Select a branch to compare against. To review working tree changes, choose Uncommitted.',
    }),
    merge_base_unavailable: Object.freeze({
      title: 'Could not find a common ancestor',
      description: 'The current and comparison branches have no available common ancestor. Choose another comparison branch and retry.',
    }),
  }),
  'zh-Hans': Object.freeze({
    default_branch_unavailable: Object.freeze({
      title: '尚未设置比较基准',
      description: '选择一个分支作为比较基准；查看工作区当前更改可选择“未提交”。',
    }),
    merge_base_unavailable: Object.freeze({
      title: '无法确定共同祖先',
      description: '当前分支和比较分支没有可用的共同祖先。选择其他比较分支后重试。',
    }),
  }),
  'zh-Hant': Object.freeze({
    default_branch_unavailable: Object.freeze({
      title: '尚未設定比較基準',
      description: '選擇一個分支作為比較基準；查看工作區目前的變更可選擇「未提交」。',
    }),
    merge_base_unavailable: Object.freeze({
      title: '無法確定共同祖先',
      description: '目前分支和比較分支沒有可用的共同祖先。選擇其他比較分支後重試。',
    }),
  }),
});

function languageKey(locale) {
  if (typeof locale !== 'string') return 'en';
  const normalized = locale.replaceAll('_', '-');
  if (!/^zh(?:-|$)/i.test(normalized)) return 'en';
  return /(?:^|-)(?:Hant|HK|TW|MO)(?:-|$)/i.test(normalized) ? 'zh-Hant' : 'zh-Hans';
}

// The query error flag wins over stale expected data. Unknown states return
// null so the original load failure view and Retry remain authoritative.
export function reviewComparisonMessage(queryState, locale) {
  if (queryState == null || queryState.isError === true) return null;
  const summary = queryState.data;
  if (summary?.type !== 'expected') return null;
  if (summary.reason !== 'default_branch_unavailable' && summary.reason !== 'merge_base_unavailable') return null;
  return messages[languageKey(locale)][summary.reason];
}
