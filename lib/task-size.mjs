// Keep the Jira field separate from the scheduler's inferred S/M/L estimate.
export function jiraSizeValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) value = value.value ?? value.name;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  return text || null;
}

// Maps the Jira "Size" value (S/M/L, XS/XL, Small/Medium/Large, klein/mittel/gross, T-shirt style) to the scheduler's S/M/L.
// Returns null for values that cannot be mapped (numbers, unknown text), so the agent estimate stays the fallback.
export function schedulerSizeFromJira(value) {
  const text = jiraSizeValue(value);
  if (!text) return null;
  const t = text.toLowerCase().replace(/[^a-zäöüß]/g, '');
  if (['xs', 's', 'small', 'klein', 'tiny', 'xsmall'].includes(t)) return 'S';
  if (['m', 'medium', 'mittel'].includes(t)) return 'M';
  if (['l', 'xl', 'xxl', 'large', 'xlarge', 'gross', 'groß', 'big', 'huge'].includes(t)) return 'L';
  return null;
}
