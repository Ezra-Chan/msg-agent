export function normalizeNeedsInputOption(option) {
  if (typeof option === 'string') {
    return { label: option, desc: '', recommended: false };
  }
  return {
    label: String(option?.label || ''),
    desc: String(option?.desc || ''),
    recommended: option?.recommended === true,
  };
}

// 把拍板问题规约成“问题 + 纯文字选项”，供回复后的会话历史展示。
export function buildNeedsInputSummary(questions) {
  return (Array.isArray(questions) ? questions : [])
    .map((question) => {
      const text = typeof question === 'string' ? question : String(question?.text || '');
      const options = typeof question === 'object' && Array.isArray(question?.options)
        ? question.options.map(normalizeNeedsInputOption).filter((option) => option.label)
        : [];
      return { text, options };
    })
    .filter((item) => item.text);
}
