import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
// Production-location build candidate. Review only here; run after Root copies
// the paired main.m and this file into the owned native component directory.
const directory=import.meta.dirname, executable=path.join(directory,'ChatNPD Chrome Profile');
execFileSync('/usr/bin/clang',['-fobjc-arc','-O2','-Wall','-Wextra','-arch','arm64','-arch','x86_64',path.join(directory,'main.m'),'-framework','AppKit','-framework','Security','-framework','CoreGraphics','-framework','ApplicationServices','-o',executable],{stdio:'inherit'});
execFileSync('/usr/bin/codesign',['--force','--sign','-','--identifier','com.miaoyijun.chatnpd.chrome-profile',executable],{stdio:'inherit'});
execFileSync('/usr/bin/codesign',['--verify','--strict',executable],{stdio:'inherit'});
const sha256=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const manifest={version:1,component:'chatnpd-google-chrome-profile',binary:'ChatNPD Chrome Profile',executable:'ChatNPD Chrome Profile',signingIdentifier:'com.miaoyijun.chatnpd.chrome-profile',supportedOperations:['inspect','focus','quit','assert-removable','hide','presentation-state','present-window','confirmation-state'],expectedIdentityRequiredForPresentation:true,doesNotHideDesktopChrome:true,googleBundleId:'com.google.Chrome',googleTeamId:'EQHXZ8M8AV',exactArgumentInspection:true,currentUserProcessInspection:true,doesNotDecodeEnvironment:true,doesNotLaunchChrome:true,normalQuitRequiresExactOwnedRoot:true,desktopProfileInspectionOnly:true,desktopRootScope:'system-user-google-chrome',doesNotReadCredentials:true,binarySha256:sha256(executable),sourceSha256:sha256(path.join(directory,'main.m')),buildScriptSha256:sha256(import.meta.filename)};
fs.writeFileSync(path.join(directory,'native-build.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify({compiled:true,signed:true,sha256:manifest.binarySha256}));
