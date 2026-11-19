// Empty or masked drafts must never overwrite a saved credential.
export function secretFields(value, key = 'apiKey') {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && !/[*•●…]/u.test(text) ? { [key]: text } : {};
}
