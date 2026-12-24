/**
 * Read a secret from the environment, tolerating how hosting dashboards store it:
 * surrounding spaces and a pair of wrapping quotes ("value" or 'value') are removed.
 * Returns undefined when unset or empty.
 */
export function envSecret(name: string): string | undefined {
  const raw = process.env[name];
  if (raw == null) return undefined;
  let value = raw.trim();
  if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
    value = value.slice(1, -1).trim();
  }
  return value || undefined;
}
