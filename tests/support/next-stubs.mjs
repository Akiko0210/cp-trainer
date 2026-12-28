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
/** Its cookies land in the same jar, as they would in the browser's next request. */
export class NextResponse extends Response {
  cookies = { set: (name, value) => void jar.set(name, value) };
  static json(body, init) {
    return new NextResponse(JSON.stringify(body), init);
  }
  static redirect(url, status = 307) {
    return new NextResponse(null, { status, headers: { Location: String(url) } });
  }
}
