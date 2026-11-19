import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * A name used in a function that nothing declares is not an error until that line runs - and
 * then it is a ReferenceError, every time. In the headset that cost a whole picture: the menu
 * of a pilot who has been shot down (xr/VRMatchMenu.js) named a `session` its function was
 * never given, the menu is built inside the frame's script before anything is drawn, and so
 * from the moment a pilot was down not one frame was drawn - a black headset until their clone
 * was out. Nothing on the flat page builds that menu, so nothing else had ever run the line.
 *
 * This reads every file of the game and fails for any name that is neither declared in the
 * file nor something the browser or the language provides.
 */

const require = createRequire(import.meta.url);
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;
const globals = require('globals');

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const KNOWN = new Set([...Object.keys(globals.browser), ...Object.keys(globals.builtin), ...Object.keys(globals.worker)]);

function sourceFiles(dir, found = []) {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) sourceFiles(path, found);
        else if (/\.jsx?$/.test(entry.name)) found.push(path);
    }
    return found;
}

/** Names a file uses that nothing in it declares: [{ name, line }]. */
function undeclaredNames(source) {
    const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
    const found = [];
    traverse(ast, {
        Program(path) {
            for (const [name, node] of Object.entries(path.scope.globals)) {
                if (!KNOWN.has(name)) found.push({ name, line: node.loc?.start.line ?? 0 });
            }
            path.stop();
        },
    });
    return found;
}

test('the check sees a name that a function uses without being given it', () => {
    const found = undeclaredNames('function row(presenter) { return [presenter.id, session.chat.channel, window.innerWidth]; }\nexport default row;');
    assert.deepEqual(found, [{ name: 'session', line: 1 }]);
});

test('no file of the game uses a name that nothing declares', () => {
    const files = sourceFiles('src/game');
    assert.ok(files.length > 100, 'the game\'s files were found');
    const problems = files.flatMap((file) => undeclaredNames(readFileSync(join(ROOT, file), 'utf8'))
        .map(({ name, line }) => `${file}:${line} ${name}`));
    assert.deepEqual(problems, []);
});
