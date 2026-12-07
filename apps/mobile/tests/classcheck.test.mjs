import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { CLASSCHECK_PARENT, classCheckParentUrls, openClassCheckParent } from '../src/classcheck.ts';

/** A stand-in for Linking.openURL: `installed` URLs open, every other URL rejects. */
function opener(installed) {
  const tried = [];
  return { tried, open: async (url) => { tried.push(url); if (!installed.includes(url)) throw new Error('No handler for ' + url); } };
}

test('the Family tab opens the ClassCheck parent app when it is installed', async () => {
  const { tried, open } = opener([CLASSCHECK_PARENT.app]);
  assert.equal(await openClassCheckParent(open, 'ios'), 'classcheck://');
  assert.deepEqual(tried, ['classcheck://']);
});

test('without the app it falls back to the store listing when there is one, then the web', async () => {
  assert.deepEqual(classCheckParentUrls('web'), ['classcheck://', 'https://classcheck.io/family']);
  for (const platform of ['ios', 'android']) {
    const store = CLASSCHECK_PARENT.store[platform];
    const urls = classCheckParentUrls(platform);
    assert.deepEqual(urls, ['classcheck://', ...(store ? [store] : []), 'https://classcheck.io/family']);
    const { tried, open } = opener([urls.at(-2), urls.at(-1)].filter((url) => url !== 'classcheck://'));
    assert.equal(await openClassCheckParent(open, platform), store ?? 'https://classcheck.io/family');
    assert.deepEqual(tried, store ? ['classcheck://', store] : ['classcheck://', 'https://classcheck.io/family']);
  }
  const { open } = opener([]);
  assert.equal(await openClassCheckParent(open, 'ios'), null);
});

test('the guardian view links to ClassCheck, and the app has no attendance or bus screens', () => {
  const today = readFileSync(new URL('../src/screens/Today.tsx', import.meta.url), 'utf8');
  assert.match(today, /openClassCheckParent\(/);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = new URL(name, dir);
      if (statSync(path).isDirectory()) walk(new URL(name + '/', dir));
      else if (/\.tsx?$/.test(name)) files.push(path);
    }
  };
  walk(new URL('../app/', import.meta.url));
  walk(new URL('../src/', import.meta.url));
  const owned = /\b(attendance|absences?|tardy|bus(es)?|transport|trips?)\b/i;
  for (const file of files) {
    if (file.pathname.endsWith('/src/classcheck.ts')) continue;
    assert.doesNotMatch(file.pathname.split('/apps/mobile/')[1], owned, 'route or module named for ClassCheck data');
    const code = readFileSync(file, 'utf8').replace(/['"`][^'"`\n]*['"`]/g, '').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
    if (file.pathname.endsWith('/src/screens/Today.tsx')) continue;
    assert.doesNotMatch(code, /\b(attendance|tardy)\w*/i, file.pathname);
  }
});
