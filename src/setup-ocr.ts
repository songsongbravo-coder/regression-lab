// npm run setup:ocr — creates the project-local Python environment for captchaMode "local" (ddddocr).
// Self-contained on purpose: the Dockerfile runs it before the rest of the source is copied.
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const venv=path.join(root,'.venv-ocr');
// Keep in sync with ocrPython() in local-ocr.ts.
const python=path.join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');
const minimum=[3,12];
const hint='或用 PYTHON=/path/to/python3 npm run setup:ocr 指定解释器';
function stop(message:string):never{console.error('\n'+message);process.exit(1);}

const candidates=process.env.PYTHON?[process.env.PYTHON]:process.platform==='win32'?['py','python']:['python3','python'];
let base='',found='';
for(const candidate of candidates){
 const probe=spawnSync(candidate,['-c','import sys;print("%d.%d"%sys.version_info[:2])'],{encoding:'utf8'});
 if(probe.status!==0)continue;
 const version=probe.stdout.trim(),[major,minor]=version.split('.').map(Number);found=candidate+'（Python '+version+'）';
 if(major>minimum[0]||(major===minimum[0]&&minor>=minimum[1])){base=candidate;break;}
}
if(!base)stop(found?`需要 Python ${minimum.join('.')} 或更高版本，当前找到 ${found}。请安装新版 Python 后重试，${hint}。`:`未找到 Python 3。请安装 Python ${minimum.join('.')} 或更高版本后重试，${hint}。`);

console.log('使用 '+found+' 创建 .venv-ocr');
if(spawnSync(base,['-m','venv',venv],{cwd:root,stdio:'inherit'}).status!==0)stop('创建 Python 虚拟环境失败。Debian/Ubuntu 需要先安装 python3-venv。');
console.log('安装 ocr/requirements.txt（网络受限时可设置 PIP_INDEX_URL 使用公司镜像）');
const install=spawnSync(python,['-m','pip','install','--disable-pip-version-check','--no-input','-r',path.join(root,'ocr','requirements.txt')],{cwd:root,stdio:'inherit'});
if(install.status!==0)stop('安装依赖失败。网络受限时可设置 PIP_INDEX_URL=https://<公司镜像>/simple 后重试。');
const check=spawnSync(python,['-I',path.join(root,'ocr','recognize.py'),'--self-test'],{cwd:root,encoding:'utf8'});
if(check.status!==0)stop('自检失败：'+((check.stderr||'').trim().split('\n').pop()||'退出码 '+check.status));
const info=JSON.parse(check.stdout);
console.log(`本地验证码识别环境已就绪：ddddocr ${info.ddddocr}，onnxruntime ${info.onnxruntime}，Python ${info.python}（.venv-ocr）`);
