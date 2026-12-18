import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness, find, loadModule } from './componentHarness.mjs';

function screen(challenge, verifyStaffMfa) {
  const { react, jsx, render } = componentHarness();
  const View = loadModule('features/public/auth/staff/StaffVerification.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    '../../../../core/api/services/staff.service': { verifyStaffMfa }, './staffAuthUi': {},
  }).default;
  let signedIn;
  const draw = () => render(() => View({ challenge, onSuccess: result => { signedIn = result; } }));
  const code = () => find(draw(), n => n.props.autoComplete === 'one-time-code');
  const submit = async value => {
    code().onChange({ target: { value } });
    await draw().props.onSubmit({ preventDefault() {} });
    return signedIn;
  };
  return { draw, code, submit };
}

test('staff setup uses a new challenge after email and requires recovery code acknowledgment', async () => {
  const form = screen({ stage: 'email', token: 'first' }, async (token, value) => {
    if (token === 'first') return { mfa: { stage: 'setup', token: 'second', codes: ['fixture'] } };
    assert.equal(token, 'second');
    assert.equal(value, '012345');
    return { success: true };
  });
  assert.equal(await form.submit('123456'), undefined);
  assert.ok(find(form.draw(), n => n.props.type === 'checkbox').required);
  assert.equal(form.code().value, '');
  assert.equal((await form.submit('012345')).success, true);
});

test('staff can switch from an invalid authenticator code to recovery without signing in early', async () => {
  const form = screen({ stage: 'verify', token: 'first' }, async (_, value) => {
    if (value.length !== 20) throw { response: { data: { message: 'Invalid code' } } };
    return { success: true };
  });
  assert.equal(await form.submit('123456'), undefined);
  assert.equal(find(form.draw(), n => n.props.role === 'alert').children, 'Invalid code');
  find(form.draw(), n => n.props.children === 'Use a recovery code').onClick();
  assert.equal(form.code().maxLength, 20);
  assert.equal((await form.submit('a'.repeat(20))).success, true);
});
