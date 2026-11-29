import test from 'node:test';
import assert from 'node:assert/strict';

// Stock / Inventory is the hotel admin's record of what the hotel holds and
// what it is worth. Only hotel admins and owners may see or change it.
// No database: only each route's role check (the handler before the
// controller) runs.
const roleCheck = async (router, method, path, role) => {
  const layer = router.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  assert.ok(layer, `${method.toUpperCase()} ${path} is registered`);
  const { handle } = layer.route.stack[layer.route.stack.length - 2];
  const req = { method: method.toUpperCase(), authVerified: true, user: { _id: 'u1', role: { name: role } }, headers: {}, cookies: {}, body: {}, params: {}, query: {} };
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { resolve(this.statusCode); return this; } };
    handle(req, res, (err) => resolve(err ? err.status || err.statusCode || 500 : 200));
  });
};

test('only hotel admins and owners can see or change stock', async () => {
  const { default: stockRoutes } = await import('../routes/stockRoutes.js');
  const routes = [['get', '/'], ['post', '/'], ['put', '/:id'], ['delete', '/:id'], ['patch', '/:id/adjust']];
  for (const [method, path] of routes) {
    for (const role of ['hoteladmin', 'owner']) {
      assert.equal(await roleCheck(stockRoutes, method, path, role), 200, `${role} ${method} ${path}`);
    }
    for (const role of ['manager', 'receptionist', 'waiter', 'chief', 'guest']) {
      assert.equal(await roleCheck(stockRoutes, method, path, role), 403, `${role} ${method} ${path}`);
    }
  }
});
