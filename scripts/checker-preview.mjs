import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const { chromium }=createRequire(new URL('../mobile/package.json',import.meta.url))('playwright-core');
const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
const errors=[];
const user={id:90001,role:'checker',email:'checker@example.test',full_name:'Demo Checker',is_active:true,is_verified:true,subscription_plan:'free'};
const question={id:123,module_id:1,question_number:1,question_text:'Which word most precisely completes the sentence?',question_type:'multiple_choice',options:[{id:'A',text:'lucid'},{id:'B',text:'vague'},{id:'C',text:'obscure'},{id:'D',text:'ambiguous'}],correct_answer:['A'],explanation:'Lucid means clear and easy to understand.',difficulty:'easy',domain:'craft_and_structure',skill_tags:[],passage:null,edit_version:'a'.repeat(64)};
const output=resolve('docs/checker-preview');await mkdir(output,{recursive:true});
try{
 const context=await browser.newContext({viewport:{width:1440,height:1050}});
 await context.addInitScript(user=>{localStorage.setItem('auth-storage',JSON.stringify({state:{user,isAuthenticated:true},version:0}));localStorage.setItem('token','local-preview-only');},user);
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname.startsWith('/api/')){
   let data={};const path=url.pathname.replace('/api/v1','');
   if(path==='/auth/me'||path==='/users/me')data=user;
   else if(path==='/questions')data={items:[{...question,test_id:1,test_title:'SAT Reading / Demo mock',matched_in:null}],total:1,page:1,page_size:20,total_pages:1};
   else if(path==='/checker/activity')data=[{actor_name:'Demo Checker',entity_type:'question',action:'corrected',items:4},{actor_name:'Demo Checker',entity_type:'question',action:'reviewed',items:7}];
   else if(path==='/tests/questions/123')data=question;
   else if(path==='/questions/123/copies')data={fingerprintable:true,reason:null,primary:{id:123,question_number:1,test_id:1,test_title:'Demo mock',module_id:1,section:'reading_writing',module:'module_1',is_official:false,answers:['A'],usage:{homework_pools:1,book_units:0,answered:0,in_progress:0}},copies:[]};
   else if(path==='/telegram/status')data={connected:true};
   else if(path==='/operations/heartbeat')return route.fulfill({status:204});
   else return route.fulfill({status:404,json:{detail:'No preview fixture'}});
   return route.fulfill({status:200,json:data});
  }
  if(url.hostname!=='localhost')return route.abort();
  const root=resolve('web/dist/web/browser');let path=resolve(root,decodeURIComponent(url.pathname).replace(/^\//,''));
  if(path!==root&&!path.startsWith(root+'\\')&&!path.startsWith(root+'/'))return route.abort();
  const extension=url.pathname.split('.').pop();const mime={js:'application/javascript',css:'text/css',png:'image/png',svg:'image/svg+xml',woff2:'font/woff2',ico:'image/x-icon'}[extension];
  if(!mime)path=resolve(root,'index.html');
  try{return route.fulfill({status:200,body:await readFile(path),contentType:mime||'text/html'});}catch{return route.fulfill({status:404,body:'Missing local asset'});}
 });
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://localhost:8083/checker',{waitUntil:'networkidle'});
 await page.getByRole('heading',{name:'Checker workspace'}).waitFor();
 await page.getByText('Which word most precisely completes the sentence?',{exact:true}).waitFor();
 await page.screenshot({path:resolve(output,'workspace.png'),animations:'disabled'});
 await page.getByRole('button',{name:'Open & correct',exact:true}).click();
 await page.getByRole('heading',{name:'Edit question #123'}).waitFor();
 await page.screenshot({path:resolve(output,'question-editor.png'),animations:'disabled'});
 await writeFile(resolve(output,'verification.json'),JSON.stringify({rendering:'Offline Angular build with invented demo data; no production API or accounts',errors},null,2));
 if(errors.length)throw new Error(errors.join('\n'));console.log('Checker workspace and instant question editor rendered successfully.');
}finally{await browser.close();}
