// Synthetic offline checks: no upload, AI call, analytics, purchase or real data.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
for(const [platform,rel] of [['Web','public/app/index.html'],['Android','android/app/src/main/assets/www/index.html']]){
 const html=fs.readFileSync(path.join(__dirname,'..',rel),'utf8');
 for(const m of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);
 const start=html.indexOf('function renderHome(){'),end=html.indexOf('function cardHtml(',start);
 assert.ok(start>0&&end>start);
 let click=0;
 const els={};
 const document={getElementById(id){return els[id]??(els[id]={style:{},classList:{add(){},remove(){}},addEventListener(e,cb){this.cb=cb;}})}};
 const c={document,S:{isPro:false,freeUsed:0,analyses:[]},MAX_FREE:1,canScan:()=>c.can,freeLeft:()=>Math.max(0,1-c.S.freeUsed),goScanner:()=>click++,goPaywall(){throw Error('direct paywall must not be called in renderHome');},cardHtml:()=>'<article>Analisi di test</article>',can:true};
 vm.createContext(c);vm.runInContext(html.slice(start,end),c);
 const render=()=>{vm.runInContext('renderHome()',c);return els['home-list'].innerHTML;};
 assert.match(render(),/Inizia la prima analisi gratuita/);
 assert.match(render(),/1\. Scegli il documento[\s\S]*2\. Leggi il risultato[\s\S]*3\. Decidi come rispondere/);
 assert.match(render(),/caso inventato/);
 els['btn-es'].cb();assert.equal(click,1);
 c.S.freeUsed=1;c.can=false;assert.match(render(),/Vedi le opzioni per un’altra analisi/);assert.doesNotMatch(render(),/Inizia la prima analisi gratuita/);
 c.can=true;assert.match(render(),/Analizza in anteprima/);
 c.S.isPro=true;assert.match(render(),/Analizza una polizza/);
 c.S.analyses=[{}];assert.match(render(),/Le tue analisi precedenti/);assert.match(render(),/Analisi di test/);assert.match(render(),/id="btn-es"/);
 const scanner=html.slice(html.indexOf('id="screen-scanner"'),html.indexOf('id="screen-analyzing"'));
 assert.ok(scanner.indexOf('id="sinistro-input"')<scanner.indexOf('id="upload-zone"'),'context must precede auto-launch file selection');
 assert.match(scanner,/Quando scegli PDF o foto parte l’analisi/);
 assert.match(html,/2 di 3 · Leggi il risultato/);assert.match(html,/3 di 3 · Prepara la risposta/);
 console.log(platform+': PASS sintassi, quattro stati CTA, analisi precedenti, contesto prima del file, guida risultato/bozza');
}
