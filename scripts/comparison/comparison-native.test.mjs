import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const scriptDirectory = dirname(fileURLToPath(import.meta.url))
import { createCounterReader, missingPython } from './comparison-counters.mjs'
import { runPython } from './comparison-test-python.mjs'

const hangCap = 30_000

function pythonTest(context, source) {
  const result = runPython(context, ['-B', '-c', source, scriptDirectory])
  if (result) assert.equal(result.status, 0, result.stderr)
}

const node = spawnSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).stdout.trim()
for (const [name, runtime] of [
  ['this runtime', process.execPath],
  ['Node', node],
]) {
  test(`a missing Python ends the counter reader before its timeout in ${name}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'comparison-no-python-'))
    try {
      const script = join(directory, 'reader.mjs')
      await writeFile(
        script,
        `import { createCounterReader } from ${JSON.stringify(new URL('./comparison-counters.mjs', import.meta.url).href)}
const options = { platform: 'linux', timeoutMilliseconds: ${hangCap * 10} }
console.log(JSON.stringify(await createCounterReader({}, options)))
`,
      )
      // The only folder on PATH holds no python3.
      const env = { ...process.env, PATH: directory }
      const result = spawnSync(runtime, [script], { encoding: 'utf8', env, timeout: hangCap })
      assert.equal(result.status, 0, result.error?.message ?? result.stderr)
      const reason = missingPython('linux')
      assert.match(reason, /Install python3/)
      assert.deepEqual(JSON.parse(result.stdout), { skipped: true, reason })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}

test('a test that needs Python fails in CI and is skipped elsewhere when Python is missing', () => {
  const skipped = []
  const printed = []
  const context = { skip: (message) => skipped.push(message) }
  const options = {
    executable: 'python3-that-does-not-exist',
    warn: (message) => printed.push(message),
  }
  assert.throws(() => runPython(context, [], { ...options, ci: true }), /Python 3 is missing/)
  assert.deepEqual(skipped, [])
  assert.equal(runPython(context, [], { ...options, ci: false }), undefined)
  assert.deepEqual(skipped, [missingPython(process.platform)])
  assert.deepEqual(printed, skipped)
})

test('Mach conversion and v6 ABI layout preserve integer precision', (context) => {
  pythonTest(
    context,
    `
import ctypes, importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-rusage.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
assert module.nanoseconds(3, 125, 3) == 125
assert module.nanoseconds(100000000000000000001, 125, 3) == 4166666666666666666708
assert ctypes.sizeof(module.Usage) == 464
assert module.Usage.ri_proc_start_abstime.offset == 80
assert module.Usage.ri_instructions.offset == 248
assert module.Usage.ri_cycles.offset == 256
assert module.Usage.ri_energy_nj.offset == 336
assert 'ri_proc_start_abstime' in module.KEEP
assert 'ri_proc_exit_abstime' in module.KEEP
`,
  )
})

test('Linux perf attribute ABI has 64-bit hybrid config and thread-only inheritance', (context) => {
  pythonTest(
    context,
    `
import ctypes, importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-perf.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
assert ctypes.sizeof(module.Attr) == 128
assert module.Attr.config.offset == 8
assert module.Attr.flags.offset == 40
attr = module.Attr()
attr.config = 1 | (10 << 32)
attr.flags = (1 << 1) | (1 << 5) | (1 << 6) | (1 << 35)
assert attr.config == 42949672961
assert attr.flags & (1 << 35)
`,
  )
})

test('unavailable platforms skip native channels with a stated reason', async () => {
  const reader = await createCounterReader({}, { platform: 'win32' })
  assert.equal(reader.skipped, true)
  assert.match(reader.reason, /unavailable on win32/)
})

test('Mac line server reports absence on other operating systems', (context) => {
  if (process.platform === 'darwin') return context.skip('This checks the non-macOS absence path')
  const result = runPython(context, ['-B', join(scriptDirectory, 'comparison-rusage.py')])
  if (!result) return
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    ready: false,
    reason: 'RUSAGE_INFO_V6 requires macOS',
  })
})

test('Linux attachment rejects thread churn and closes partially attached descriptors', (context) => {
  pythonTest(
    context,
    `
import errno, importlib.util, os, pathlib, sys, types
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-perf.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
reader = module.Reader.__new__(module.Reader)
reader.syscall = 298
reader.processes = {}
reader.pmus = [{'name': 'cpu', 'type': 0}]
opened = []
read_fd, write_fd = os.pipe()
def syscall(*args):
    fd = os.dup(read_fd)
    opened.append(fd)
    return fd
reader.libc = types.SimpleNamespace(syscall=syscall, ioctl=lambda *args: 0)
try:
    with patch.object(pathlib.Path, 'read_text', return_value='7 (worker) S ' + '0 ' * 18 + '42'), patch.object(pathlib.Path, 'iterdir', side_effect=[[pathlib.Path('7')], [pathlib.Path('7'), pathlib.Path('8')]]):
        try:
            reader.attach(7)
            raise AssertionError('Thread churn must make attachment unavailable')
        except OSError as error:
            assert error.errno == errno.EAGAIN
    assert not reader.processes
    for fd in opened:
        try:
            os.fstat(fd)
            raise AssertionError('Partially attached descriptor leaked')
        except OSError as error:
            assert error.errno == errno.EBADF
finally:
    reader.close()
    os.close(read_fd)
    os.close(write_fd)
`,
  )
})

test('review 3: zombie identity is rejected without hardware access', (context) => {
  pythonTest(
    context,
    `
import errno, importlib.util, pathlib, sys
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-perf.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
for state in ['Z', 'X', 'x']:
    with patch.object(pathlib.Path, 'read_text', return_value='7 (worker) ' + state + ' ' + '0 ' * 18 + '42'):
        try:
            module.identity(7)
            raise AssertionError('Exited unreaped processes must be unavailable')
        except OSError as error:
            assert error.errno == errno.ESRCH
            assert 'exited' in str(error).lower()
`,
  )
})

test('review 3: real exited unreaped child loses coverage and closes descriptors', (context) => {
  if (process.platform !== 'linux') return context.skip('Linux /proc process states are required')
  const result = runPython(
    context,
    [
      '-B',
      '-c',
      `
import errno, importlib.util, os, pathlib, sys, time
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-perf.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
read_fd, write_fd = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(write_fd)
    os.read(read_fd, 1)
    os._exit(0)
os.close(read_fd)
reader = module.Reader()
try:
    attached = reader.start([pid])['processes'][str(pid)]
    if 'error' in attached:
        print('SKIP: perf events unavailable: ' + attached.get('reason', str(attached['error'])))
    else:
        fds = [entry[0] for entry in reader.processes[pid]['events']]
        os.write(write_fd, b'1')
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            state = pathlib.Path(f'/proc/{pid}/stat').read_text().split(') ')[1].split()[0]
            if state == 'Z':
                break
            time.sleep(0.001)
        assert state == 'Z', 'Child must remain unreaped for this regression'
        value = reader.read(pid)
        assert 'error' in value, 'Zombie was accepted as complete counter coverage'
        assert 'exited' in value.get('reason', str(value['error'])).lower()
        assert pid not in reader.processes
        for fd in fds:
            try:
                os.fstat(fd)
                raise AssertionError('Exited process descriptor leaked')
            except OSError as error:
                assert error.errno == errno.EBADF
finally:
    reader.close()
    os.close(write_fd)
    os.waitpid(pid, 0)
`,
      scriptDirectory,
    ],
    { timeout: 10000 },
  )
  if (!result) return
  assert.equal(result.status, 0, result.stderr)
  if (result.stdout.startsWith('SKIP:')) context.skip(result.stdout.trim())
})

test('attachment failure reasons survive subsequent native reads', (context) => {
  pythonTest(
    context,
    `
import errno, importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-perf.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
reader = module.Reader()
def denied(pid):
    raise OSError(errno.EPERM, 'Hardware counters permission denied')
reader.attach = denied
reader.start([7])
assert reader.read(7)['error'] == errno.EPERM
assert 'permission denied' in reader.read(7)['reason']
reader.close()
`,
  )
})

test('review 5: zero-filled successful rusage requires positive per-channel capability calibration', (context) => {
  pythonTest(
    context,
    `
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(sys.argv[1]) / 'comparison-rusage.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
before = {name: 0 for name in module.KEEP}
after = dict(before, ri_user_time=1000000000)
capabilities = module.capabilities_from_samples(before, after)
assert all(not value['available'] for value in capabilities.values())
after.update(ri_instructions=100, ri_cycles=200, ri_energy_nj=50)
capabilities = module.capabilities_from_samples(before, after)
assert capabilities['instructions']['available']
assert capabilities['cycles']['available']
assert capabilities['energyJ']['available']
assert not capabilities['pCoreSeconds']['available']
assert all(value.get('reason') for value in capabilities.values() if not value['available'])
`,
  )
})
