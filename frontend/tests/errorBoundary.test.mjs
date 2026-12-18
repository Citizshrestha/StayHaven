import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadModule } from './componentHarness.mjs';

test('error fallback makes no claim of delivery and includes the reference if reporting is available', () => {
  let reported;
  const window = {};
  const { default: Boundary } = loadModule('shared/components/ErrorBoundary.jsx', {
    react: React, 'react/jsx-runtime': jsx, 'lucide-react': { AlertTriangle: 'span', RefreshCw: 'span', Home: 'span' },
    './ErrorBoundary.module.css': {}, '../../core/utils/staleBuild': { isStaleBuildError: () => false },
  }, { window, console: { error() {} } });
  const view = new Boundary({});
  view.setState = patch => Object.assign(view.state, patch);
  view.setState(Boundary.getDerivedStateFromError());
  const error = new Error('internal test message');
  view.componentDidCatch(error, {});
  const html = renderToStaticMarkup(view.render());
  assert.doesNotMatch(html, /notified|internal test message|working on it/i);
  assert.ok(html.includes(view.state.errorId));
  assert.match(html, /check its status/i);
  window.Sentry = { captureException: (_, options) => { reported = options.tags.errorId; } };
  view.componentDidCatch(error, {});
  assert.equal(reported, view.state.errorId);
});
