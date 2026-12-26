/** Runs every test/*.test.ts file in its own process, several at a time. */
const { spawn } = require('child_process')
const { readdirSync } = require('fs')
const os = require('os')
const path = require('path')

const root = path.resolve(__dirname, '..')
const TIMEOUT = 120_000
const names = process.argv.slice(2)
const files = readdirSync(path.join(root, 'test')).filter(
  file => file.endsWith('.test.ts') && (!names.length || names.some(name => file.includes(name)))
)
const total = files.length
const failed = []

function runFile(file) {
  return new Promise(resolve => {
    const child = spawn(
      process.execPath,
      [
        ...['-r', './test/slowbuffer-shim.js', '-r', 'ts-node/register/transpile-only'],
        ...['-r', 'tsconfig-paths/register', path.join('test', file)]
      ],
      {
        cwd: root,
        timeout: TIMEOUT,
        env: {
          FORM_ENCRYPTION_KEY: 'a-long-random-test-key-0123456789',
          ...process.env,
          NODE_ENV: 'test'
        }
      }
    )
    let output = ''
    child.stdout.on('data', data => (output += data))
    child.stderr.on('data', data => (output += data))
    child.on('error', error => (output += error.stack))
    child.on('close', (code, signal) => {
      if (code === 0) {
        console.log(`PASS ${file}`)
      } else {
        failed.push(file)
        console.log(`FAIL ${file}${signal ? ` (${signal})` : ''}\n${output}`)
      }
      resolve()
    })
  })
}

async function worker() {
  while (files.length) await runFile(files.shift())
}

async function main() {
  if (total === 0) throw new Error('No matching test files')

  const workers = Math.max(1, Math.min(6, os.cpus().length - 1))
  await Promise.all(Array.from({ length: workers }, worker))
  console.log(`\n${total - failed.length} of ${total} server test files passed`)
  if (failed.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
