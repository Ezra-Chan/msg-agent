'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { installJoyAnywherePackages } = require('../lib/joyanywhere/installer');

function runtime(installed) {
  return {
    components: {
      claude: {
        installed: installed.has('claude'),
        publicEntryAvailable: installed.has('claude'),
      },
      codex: {
        installed: installed.has('codex'),
        publicEntryAvailable: false,
      },
      joycode: {
        installed: installed.has('joycode'),
        publicEntryAvailable: false,
      },
    },
  };
}

test('用户主动安装时依次安装全部 JoyAnywhere 组件并上报进度', async () => {
  const installed = new Set();
  const commands = [];
  const progress = [];

  const result = await installJoyAnywherePackages(
    (event) => progress.push(event),
    {
      inspectRuntime: () => runtime(installed),
      run: async (command, args, options) => {
        commands.push({ command, args });
        options.onOutput('installing');
        if (args.includes('@jd/joyanywhere-hook@0.1.4')) installed.add('claude');
        if (args.includes('@jd/joyanywhere-hook-codex@0.2.0')) installed.add('codex');
        if (args.includes('@jd/joyanywhere-hook-joycode@0.1.1')) installed.add('joycode');
        return { ok: true, stdout: '', stderr: '' };
      },
    },
  );

  assert.equal(commands.length, 3);
  assert.deepEqual(commands.map(({ args }) => args[2]), [
    '@jd/joyanywhere-hook@0.1.4',
    '@jd/joyanywhere-hook-codex@0.2.0',
    '@jd/joyanywhere-hook-joycode@0.1.1',
  ]);
  assert.equal(result.components.claude.publicEntryAvailable, true);
  assert.equal(result.components.codex.installed, true);
  assert.equal(result.components.joycode.installed, true);
  assert.equal(progress.at(-1).status, 'completed');
  assert.equal(progress.at(-1).percent, 100);
});

test('组件已经可用时不会重复安装', async () => {
  const installed = new Set(['claude', 'codex', 'joycode']);
  let runs = 0;

  const result = await installJoyAnywherePackages(
    null,
    {
      inspectRuntime: () => runtime(installed),
      run: async () => {
        runs += 1;
        return { ok: true, stdout: '', stderr: '' };
      },
    },
  );

  assert.equal(runs, 0);
  assert.equal(result.components.codex.installed, true);
  assert.equal(result.components.joycode.installed, true);
});

test('npm 非零退出但组件实际可用时仍判定安装成功', async () => {
  const installed = new Set(['codex', 'joycode']);

  const result = await installJoyAnywherePackages(
    null,
    {
      inspectRuntime: () => runtime(installed),
      run: async () => {
        installed.add('claude');
        return { ok: false, stderr: 'npm warning', stdout: '' };
      },
    },
  );

  assert.equal(result.components.claude.publicEntryAvailable, true);
});

test('安装后组件仍不可用时返回明确错误', async () => {
  const installed = new Set(['codex', 'joycode']);

  await assert.rejects(
    installJoyAnywherePackages(
      null,
      {
        inspectRuntime: () => runtime(installed),
        run: async () => ({ ok: false, stderr: 'permission denied', stdout: '' }),
      },
    ),
    /permission denied/,
  );
});
