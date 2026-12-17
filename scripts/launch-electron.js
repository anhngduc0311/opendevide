const { spawn } = require('child_process');
const path = require('path');

const electronExe = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const args = process.argv.slice(2);
const targetArgs = args.length > 0 ? args : ['.'];

const child = spawn(electronExe, targetArgs, {
  cwd: path.resolve(__dirname, '..'),
  env,
  stdio: 'inherit',
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
