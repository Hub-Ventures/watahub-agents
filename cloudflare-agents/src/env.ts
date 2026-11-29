/** The Worker's text bindings: its vars and secrets, without the Durable Object namespaces. */
export function textBindings(env: object): Record<string, string> {
  const entries: Array<[string, unknown]> = Object.entries(env)
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}
