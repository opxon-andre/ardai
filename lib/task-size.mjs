// Keep the Jira field separate from the scheduler's inferred S/M/L estimate.
export function jiraSizeValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) value = value.value ?? value.name;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text || null;
}
