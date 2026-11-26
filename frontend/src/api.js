// GitHub Pages build (vite --mode pages): no server exists, so requests go to the in-browser demo.
export const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === 'true';

async function request(method, url, body) {
  if (STATIC_DEMO) {
    const { mockRequest } = await import('./demo/mockApi.js');
    return mockRequest(method, url, body);
  }
  const res = await fetch(`/api${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `שגיאה (${res.status})`), { code: data.code, details: data.details });
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
};
