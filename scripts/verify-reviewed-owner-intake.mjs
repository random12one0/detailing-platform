// Disposable self-hosted verification. No .env file or cloud account is used.
import assert from "node:assert/strict";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";


const local = process.platform === "win32" ? "npipe:////./pipe/dockerDesktopLinuxEngine" : "unix:///var/run/docker.sock";
const sdk = resolve(process.env.GEMINI_FIXTURE_SDK || ".cache/gemini-offline/package/dist/umd/supabase.js");
assert.equal(createHash("sha256").update(readFileSync(sdk)).digest("hex"),"3ae8cfec4a4715f4e67aa45fe4e7c1a40d67787629c7f10e32afd7dd836edf4e");
const esbuild = createRequire(import.meta.url)(resolve(process.env.GEMINI_FIXTURE_ESBUILD || "app/node_modules/esbuild"));
const root = mkdtempSync(join(tmpdir(),"dp-intake-")), project = "dpoffice" + randomBytes(5).toString("hex");
const composeFile = join(root,"compose.json"), config = join(root,"docker"); mkdirSync(config);
const empty = join(root,"empty"); writeFileSync(empty,"");
const dockerArgs = ["--config",config,"--host",local];
const composeArgs = [...dockerArgs,"compose","-p",project,"--env-file",empty,"-f",composeFile];
const runner = promisify(execFile);
async function command(args, input) {
  if (input !== undefined) {
    try { return execFileSync("docker",args,{input,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:25000}).trim(); }
    catch (e) { const code=String(e.stderr || "").match(/ERROR:\s+([A-Z0-9]{5})\b/)?.[1]; throw Error("Local SQL command failed"+(code?" ("+code+")":"")); }
  }
  try { const {stdout} = await runner("docker",args,{encoding:"utf8",timeout:120000}); return stdout.trim(); }
  catch (e) { throw Error("Local Docker command failed: "+args.slice(dockerArgs.length).filter(x=>!x.includes(root)).slice(-5).join(" ")); }
}
const compose = (...args) => command([...composeArgs,...args]);
const sql = value => command([...dockerArgs,"exec","-i",project+"-db-1","psql","-X","-qAt","-v","ON_ERROR_STOP=1","-v","VERBOSITY=sqlstate","-U","postgres"],value);
const pass = randomBytes(22).toString("hex"), jwtSecret = randomBytes(40).toString("hex");
const dummyKey = "fictional-" + randomUUID(), wrap = randomBytes(32).toString("base64");
const b64 = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const unsigned = b64({alg:"HS256",typ:"JWT"})+"."+b64({role:"service_role",aud:"authenticated",exp:Math.floor(Date.now()/1000)+3600});
const serviceJwt = unsigned+"."+createHmac("sha256",jwtSecret).update(unsigned).digest("base64url");
const fixtureRef = "txskfjumploppqajbmxx";
async function bundle(slug, dir) {
  mkdirSync(dir);
  const out = await esbuild.build({entryPoints:[resolve("supabase/functions",slug,"index.ts")],
    bundle:true,write:false,platform:"browser",format:"esm",target:"es2022",logLevel:"silent",
    plugins:[{name:"pinned-fixture-imports",setup(b) {
      b.onResolve({filter:/^jsr:@supabase\/functions-js\/edge-runtime\.d\.ts$/},()=>({path:"types-only",namespace:"empty"}));
      b.onLoad({filter:/.*/,namespace:"empty"},()=>({contents:""}));
      b.onResolve({filter:/^npm:@supabase\/supabase-js@2\.58\.0$/},()=>({path:sdk,namespace:"sdk"}));
      b.onLoad({filter:/.*/,namespace:"sdk"},()=>({contents:"export { createClient } from "+JSON.stringify(sdk)+";",resolveDir:root}));
    }}]});
  writeFileSync(join(dir,"index.ts"),readFileSync("tests/fixtures/ownerIntakeTransport.js","utf8")+"\n"+out.outputFiles[0].text);
}
const edgeImage="supabase/edge-runtime@sha256:24e7dcf98a5da18ee8bbb2f7ed9de8852bdc482a276d07a4a28312fc12b91deb";
const authImage="supabase/gotrue@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f";
const databaseImage="postgres@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73";
const noPull = {pull_policy:"never",restart:"no"};
const services = {
  db:{...noPull,image:databaseImage,environment:{POSTGRES_PASSWORD:pass},tmpfs:["/var/lib/postgresql/data"]},
  probe:{...noPull,image:"node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5",command:["node","-e","require('node:http').createServer((req,res)=>{if(req.method==='POST'&&req.url==='/stall'){req.resume();return;}res.writeHead(404).end();}).listen(8080)"]},
  auth:{...noPull,image:authImage,environment:{
    GOTRUE_API_HOST:"0.0.0.0",GOTRUE_API_PORT:"9999",API_EXTERNAL_URL:"http://auth:9999",
    GOTRUE_SITE_URL:"http://localhost",GOTRUE_DB_DRIVER:"postgres",
    GOTRUE_DB_DATABASE_URL:"postgres://fixtureauth:"+pass+"@db:5432/postgres?search_path=auth",
    GOTRUE_JWT_SECRET:jwtSecret,GOTRUE_JWT_EXP:"3600",GOTRUE_EXTERNAL_EMAIL_ENABLED:"true",
    GOTRUE_MAILER_AUTOCONFIRM:"true",GOTRUE_DISABLE_SIGNUP:"false",GOTRUE_RATE_LIMIT_EMAIL_SENT:"30",
  }},
  rest:{...noPull,image:"postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf",environment:{
    PGRST_DB_URI:"postgres://postgres:"+pass+"@db:5432/postgres",PGRST_DB_ANON_ROLE:"anon",
    PGRST_DB_SCHEMAS:"public",PGRST_JWT_SECRET:jwtSecret,
  }},
};
function edge(folder, owner, business) {
  return {...noPull,image:edgeImage,
    volumes:[{type:"bind",source:join(root,folder),target:"/home/deno/functions/main",read_only:true}],
    command:["start","--main-service","/home/deno/functions/main"],environment:{
      SUPABASE_URL:"https://"+fixtureRef+".supabase.co",SUPABASE_SERVICE_ROLE_KEY:serviceJwt,
      BACK_OFFICE_SHOP_AI_MODE:"configure",BACK_OFFICE_SHOP_AI_WRAPPING_KEY:wrap,FIXTURE_EXPECTED_KEY:dummyKey,
      OWNER_DRAFT_ENABLED:"1", OWNER_DRAFT_USER_ID:owner, OWNER_DRAFT_BUSINESS_ID:business,
    }};
}
function writeCompose(){writeFileSync(composeFile,JSON.stringify({services,networks:{default:{internal:true}}}));}
async function endpoint(name,port) {
  return "http://"+name+":"+port;
}
async function eventually(check, description) {
  for(let i=0;i<55;i++) {try {return await check();} catch {await delay(500);}}
  throw Error("Local service did not become ready: "+description);
}
const authBody = (email,password) => JSON.stringify({email,password});
const probeCode = `
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { url, opts } = JSON.parse(input);
  if (!["auth:9999","a:9000","b:9000","old:9000","expired:9000","off:9000","failed:9000"].includes(new URL(url).host)) throw Error("unknown fixture destination");
  const r = await fetch(url, { ...opts, redirect: "error", signal: AbortSignal.timeout(65000) });
  process.stdout.write(JSON.stringify({ status: r.status, headers: [...r.headers], body: await r.text() }));
`;
async function http(url, opts={}) {
  const child = runner("docker",[...dockerArgs,"exec","-i",project+"-probe-1","node","--input-type=module","-e",probeCode],{timeout:75000});
  child.child.stdin.on("error", () => {});
  child.child.stdin.end(JSON.stringify({url,opts}));
  let raw;
  try { raw=JSON.parse((await child).stdout); } catch { throw Error("Fixture HTTP connection failed for "+new URL(url).host); }
  return new Response(raw.body,{status:raw.status,headers:raw.headers});
}
const preview = "https://deploy-preview-87--detailplatform-admin-test.netlify.app";
async function call(base, token, body={action:"status"}, origin="https://detailingplatform.com") {
  const r=await http(base+"/functions/v1/"+(base.includes("old:") ? "owner-draft" : "owner-intake-suggestions"),{method:"POST",headers:{
    "content-type":"application/json",origin,...(token?{authorization:"Bearer "+token}:{})},
    body:JSON.stringify(body)});
  return {status:r.status,cache:r.headers.get("cache-control"),data:await r.json()};
}
async function readyEdge(name) {
  const base=await endpoint(name,9000);
  await eventually(async()=>assert.equal((await call(base,null)).status,404),name);
  return base;
}
const attempts=async name=>((await compose("logs","--no-color",name)).match(/LOCAL_GEMINI_ATTEMPT/g)||[]).length;
let created=false;
try {
  await Promise.all([bundle("owner-intake-suggestions",join(root,"candidate")),bundle("owner-draft",join(root,"office"))]);
  writeCompose();created=true;
  await compose("up","-d","db","probe");
  console.log("Started internal Docker network; no host ports published.");
  await eventually(async()=>assert.equal(await sql("select 1;"),"1"),"db");
  await sql("create role anon; create role authenticated; create role service_role bypassrls; create role fixtureauth login password '"+pass+"'; create schema auth authorization fixtureauth; alter role fixtureauth set search_path=auth; create table public.businesses(id uuid primary key); create table support_sessions(session_id uuid primary key); grant select on support_sessions to service_role; alter default privileges in schema public grant select,insert on tables to service_role;");
  await compose("up","-d","auth");
  const auth=await endpoint("auth",9999);
  console.log("Waiting for local GoTrue migrations and health.");
  await eventually(async()=>assert.equal((await http(auth+"/health")).status,200),"auth");
  const signup=async email=>{
    const pw=randomUUID()+"-Aa1!";const s=await http(auth+"/signup",{method:"POST",headers:{"content-type":"application/json"},body:authBody(email,pw)});
    assert.ok(s.ok,"local signup HTTP "+s.status);
    const r=await http(auth+"/token?grant_type=password",{method:"POST",headers:{"content-type":"application/json"},body:authBody(email,pw)});
    assert.equal(r.status,200);const data=await r.json();assert.match(data.user.id,/^[\da-f-]{36}$/);assert.ok(data.access_token);
    return {id:data.user.id,token:data.access_token,email,password:pw};
  };
  const owner=await signup("fixture-owner@example.invalid"), other=await signup("fixture-other@example.invalid");
  const business=randomUUID(), otherShop=randomUUID();
  for (const file of ["20260906001000_platform_admin.sql","20260906007000_rate_limits.sql","20261127070000_back_office_shop_ai.sql"])
    await sql(readFileSync("supabase/migrations/"+file,"utf8"));
  await sql("create table business_users(business_id uuid references businesses(id),user_id uuid references auth.users(id),role text,permissions jsonb default '[]',primary key(business_id,user_id));"+
    "insert into businesses(id) values('"+business+"'),('"+otherShop+"'); insert into business_users(business_id,user_id,role) values('"+business+"','"+owner.id+"','owner'),('"+otherShop+"','"+other.id+"','owner');"+
    "insert into platform_admins(user_id) values('"+owner.id+"');");
  const {seal} = await import("../supabase/functions/_shared/shopAISecrets.js");
  const model="gemini-3.5-flash-lite", encrypted=await seal("back-office/shop-onboarding/gemini",dummyKey,wrap);
  const config=JSON.stringify({gemini:{preferredModel:model,models:[{id:model}],sealed:encrypted}});
  await sql("update shop_ai_config set revision=3, preferred_provider='gemini', connections='"+config+"';");
  const snapshot=()=>sql("select md5(row_to_json(c)::text) from shop_ai_config c; select md5(string_agg(row_to_json(m)::text,'' order by m.user_id)) from business_users m; select count(*) from shop_ai_edits;");
  const before=await snapshot();
  assert.equal(await sql("select count(*) from pg_extension where extname in ('pg_cron','pg_net');"),"0");
    services.old=edge("office",owner.id,business);
    services.a=edge("candidate",owner.id,business);
    services.a.environment.OWNER_INTAKE_NOTES_MODE="review";
    services.a.environment.OWNER_INTAKE_NOTES_REVISION="3";
    const windowId=randomUUID();
    services.b=edge("candidate",owner.id,business);
    Object.assign(services.b.environment,{OWNER_INTAKE_NOTES_MODE:"sample",OWNER_INTAKE_NOTES_REVISION:"3",
      OWNER_INTAKE_SAMPLE_WINDOW:JSON.stringify({id:windowId,origin:preview,opensAt:Date.now(),project:"https://"+fixtureRef+".supabase.co",actor:owner.id,revision:3})});
    services.failed=edge("candidate",owner.id,business);
    Object.assign(services.failed.environment,{OWNER_INTAKE_NOTES_MODE:"review",OWNER_INTAKE_NOTES_REVISION:"3",FIXTURE_PROVIDER_UNAVAILABLE:"1"});
    services.off=edge("candidate",owner.id,business);
    writeCompose(); await compose("up","-d","rest","old","a","off","b","failed");
    const manual=await readyEdge("old"), review=await readyEdge("a"), off=await readyEdge("off");
    const access={action:"access",business_id:business};
    await eventually(async()=>assert.equal((await call(review,owner.token,access)).data.suggestions,true),"owner review admission");
    await sql("update shop_ai_config set revision=4;");
    assert.equal((await call(review,owner.token,access)).status,404);
    await sql("update shop_ai_config set revision=3;");
    for (const token of [null,other.token]) assert.equal((await call(review,token,access)).status,404);
    assert.equal((await call(review,owner.token,{...access,business_id:otherShop})).status,404);
    assert.equal((await call(review,owner.token,{...access,action:"run"})).status,404);
    assert.equal((await call(off,owner.token,access)).status,404);
    const sample=await readyEdge("b"), failed=await readyEdge("failed");
    const fromPreview=(body,token=owner.token)=>call(sample,token,body,preview);
    const admitted=await fromPreview(access);
    assert.equal((await call(review,owner.token,access,preview)).status,404);
    assert.equal((await call(manual,owner.token,access,preview)).status,404);
    assert.equal((await call(sample,owner.token,access)).status,404);
    assert.equal((await call(sample,owner.token,access,"https://deploy-preview-88--detailplatform-admin-test.netlify.app")).status,404);
    const sampleBody={...access,action:"suggest",confirmed:true,requestId:randomUUID(),answers:{menu_notes:admitted.data.sampleNote},language:"en"};
    assert.equal(admitted.data.sampleNote,"We serve Mesa. Our tagline is Care by hand.");
    for (const route of [sample,review]){
      const origin=route===sample ? preview : "https://detailingplatform.com";
      for (const token of [null,other.token]) assert.equal((await call(route,token,sampleBody,origin)).status,404);
      assert.equal((await call(route,owner.token,{...sampleBody,business_id:otherShop},origin)).status,404);
    }
    assert.equal((await fromPreview({...sampleBody,answers:{menu_notes:"A different fictional shop"}})).status,400);
    assert.equal((await call(review,owner.token,{...sampleBody,answers:{menu_notes:"Contact guest@example.invalid"}})).status,400);
    await sql("delete from platform_admins where user_id='"+owner.id+"';");
    assert.equal((await fromPreview(access)).status,404);
    assert.equal((await fromPreview(sampleBody)).status,404);
    assert.equal((await call(review,owner.token,access)).data.suggestions,true);
    await sql("insert into platform_admins(user_id) values('"+owner.id+"');");
    assert.equal(await attempts("a")+await attempts("b"),0);
    await (await import("./lib/walkReviewedWebsite.mjs")).walk({business,owner,auth,http,review,off,manual,call,dummyKey,wrap,sample,failed});
    assert.equal(await attempts("a"),1);
    assert.equal(await snapshot(),before);
    assert.equal((await fromPreview({...sampleBody,requestId:randomUUID()})).status,429);
    assert.equal(await attempts("b"),1);
    assert.equal(await attempts("failed"),1);
    assert.equal(await sql("select count(*) from platform_admin_events where action='owner_intake_sample_attempt';"),"1");
    const expired=JSON.parse(services.b.environment.OWNER_INTAKE_SAMPLE_WINDOW);
    expired.opensAt=Date.now()-300001;
    services.b.environment.OWNER_INTAKE_SAMPLE_WINDOW=JSON.stringify(expired);
    writeCompose(); await compose("up","-d","--force-recreate","b");
    assert.equal((await call(await readyEdge("b"),owner.token,access,preview)).status,404);
    delete services.b.environment.OWNER_INTAKE_NOTES_MODE;
    writeCompose(); await compose("up","-d","--force-recreate","b");
    assert.equal((await call(await readyEdge("b"),owner.token,sampleBody,preview)).status,404);
    console.log("Restricted sample: one fixed input and one claim; expired, replayed, cross-shop and disarmed requests refused. Provider failure preserved the manual draft.");
} finally {
  if(created) {
    await compose("down","--volumes","--remove-orphans");
    const resources=await Promise.all(["container","volume","network"].map(kind=>command([...dockerArgs,kind,"ls",...(kind==="container"?["-a"]:[]),"-q","--filter","label=com.docker.compose.project="+project])));
    assert.deepEqual(resources,["","",""]);
  }
  assert.equal(dirname(resolve(root)),resolve(tmpdir()));
  rmSync(root,{recursive:true,force:true});
  console.log("Disposed of this run's local containers, volumes, network and temporary fixture files.");
}
