/** The current request's cookies. Tests write here instead of sending a header. */
export const jar = new Map();

export async function cookies() {
  return {
    get: (name) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name, value) => void jar.set(name, value),
    delete: (name) => void jar.delete(name),
  };
}
export const after = () => {};
export class NextResponse extends Response {}
