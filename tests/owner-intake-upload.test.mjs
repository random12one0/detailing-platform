// Capture the actual uploader before transport. Bundle its multipart file bytes in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { build } from "../app/node_modules/esbuild/lib/main.js";
import { sharedFor } from "../scripts/lib/sharedDeps.mjs";

test("named platform upload contains only the JWT-required owner entry and complete shared dependency closure", async t => {
  const slug="owner-intake-suggestions", target="kguqylyzgyzfktkfnhjb";
  const prefix="supabase/functions/", seen=[];
  const checked = await sharedFor(slug);
  assert.ok(checked.length >= 10);
  t.mock.method(globalThis,"fetch", async (url, options) => {
    assert.equal(url,"https://api.supabase.com/v1/projects/"+target+"/functions/deploy?slug="+slug);
    assert.equal(options.method,"POST");
    const data=options.body, files=new Map();
    assert.deepEqual(JSON.parse(data.get("metadata")), {name:slug,entrypoint_path:"index.ts",verify_jwt:true});
    for(const f of data.getAll("file")) {
      assert.ok(!files.has(f.name));
      files.set(f.name,await f.text());
    }
    assert.deepEqual([...files.keys()].sort(),["index.ts",...checked.map(p=>p.slice(prefix.length))].sort());
    const read=p=>readFile(new URL("../"+p,import.meta.url),"utf8");
    assert.equal(files.get("index.ts"),(await read(prefix+slug+"/index.ts")).replaceAll("../_shared/","./_shared/"));
    for (const p of checked) assert.equal(files.get(p.slice(prefix.length)),await read(p));
    const bundle=()=>build({entryPoints:["index.ts"],bundle:true,write:false,metafile:true,format:"esm",logLevel:"silent",plugins:[{
      name:"uploaded-files",setup(b){
        b.onResolve({filter:/^(npm:|jsr:)/},a=>({path:a.path,external:true}));
        b.onResolve({filter:/.*/},a=>({path:posix.normalize(posix.join(posix.dirname(a.importer),a.path)),namespace:"upload"}));
        b.onLoad({filter:/.*/,namespace:"upload"},a=>{
          assert.ok(files.has(a.path),a.path);
          return {contents:files.get(a.path),loader:a.path.endsWith(".ts")?"ts":"js"};
        });
      },
    }]});
    const result=await bundle();
    assert.equal(Object.keys(result.metafile.inputs).length, files.size);
    assert.ok(![...files.keys()].some(p=>/staging|rehearsal|ownerBrief|dashboardRules|stripe|send-email/i.test(p)));
    const digest=createHash("sha256");
    for(const [k,v] of [...files].sort(([a],[b])=>a<b?-1:1)) digest.update(k+"\0"+v.replaceAll("\r\n","\n")+"\0");
    seen.push(files.size);
    files.delete("_shared/ownerScheduleEvidence.js");
    await assert.rejects(bundle(), /ownerScheduleEvidence/);
    console.log("Named platform request captured locally. Source files:", seen.at(-1), "normalized SHA-256:",digest.digest("hex"));
    return Response.json({version:"fixture"});
  });
  const before=process.argv;
  // Fixture identity only. This isolated test process never reads a saved token.
  process.env.SUPABASE_PROJECT_REF=target;
  process.env.SUPABASE_ACCESS_TOKEN="fixture";
  try {
    process.argv=[process.execPath,"deploy-functions.mjs",slug];
    await import("../scripts/deploy-functions.mjs");
    assert.equal(seen.length,1);
  } finally { process.argv=before; }
});
