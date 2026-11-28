// References are compared ignoring case and spaces, as banks print them differently.
export const sameReference = (a, b) => {
  const norm = (v) => String(v || '').replace(/\s+/g, '').toUpperCase();
  return Boolean(norm(a)) && norm(a) === norm(b);
};
