const assert = require('node:assert/strict');
const source = process.argv[2];
const Database = require(source + '/node_modules/better-sqlite3');
const db = new Database(':memory:');
db.exec('create table probe(value text)');
db.transaction(() => db.prepare('insert into probe values(?)').run('native-compatible'))();
assert.equal(db.prepare('select value from probe').get().value,'native-compatible');
db.close();
const pty = require(source + '/node_modules/node-pty');
assert.equal(typeof pty.spawn,'function');
const verifyPtyProcess = () => new Promise((resolve, reject) => {
  let terminal, output = '', finished = false;
  const timer = setTimeout(() => {
    if (finished) return;
    finished = true;
    terminal?.kill();
    reject(new Error('PTY native process did not exit'));
  }, 6000);
  const done = (error) => {
    if (finished) return;
    finished = true; clearTimeout(timer);
    error ? reject(error) : resolve();
  };
  try {
    terminal = pty.spawn('/bin/sh', ['-c', 'printf CHATNPD_PTY_RUNTIME_OK'], {
      cwd: source, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      name: 'xterm', cols: 80, rows: 24,
    });
    terminal.onData(data => { output += data; });
    terminal.onExit(({exitCode, signal}) => {
      try {
        assert.equal(exitCode, 0); assert.ok(!signal);
        assert.equal(output, 'CHATNPD_PTY_RUNTIME_OK'); done();
      } catch (error) { done(error); }
    });
  } catch (error) { done(error); }
});
const { pathToFileURL } = require('node:url');
verifyPtyProcess().then(() => import(pathToFileURL(source + '/node_modules/objc-js/dist/index.js').href)).then(objc => {
  assert.equal(typeof objc.disposeNativeObject, 'function');
  const foundation = new objc.NobjcLibrary('/System/Library/Frameworks/Foundation.framework/Foundation');
  const object = foundation.NSString.stringWithUTF8String$('ChatNPD native check');
  assert.equal(objc.disposeNativeObject(object), true);
  assert.equal(objc.disposeNativeObject(object), false);
  assert.ok(objc.getPointer(object).every(value => value === 0));
  console.log(JSON.stringify({status:'native-runtime-compatible',electron:process.versions.electron,
    abi:process.versions.modules,sqliteInMemory:true,ptyLoaded:true,ptyProcessVerified:true,objcDisposeVerified:true}));
}).catch(error => { console.error(error); process.exitCode = 1; });
