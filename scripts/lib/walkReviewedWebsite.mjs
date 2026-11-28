import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { chromium } from "../../app/node_modules/playwright/index.mjs";

export async function walk({business,owner,auth,http,review,off,manual,call,dummyKey,wrap,sample,failed}) {
  // Intercept every URL, including the app origin. No browser request is continued.
  const app = "https://detailingplatform.com", api = "https://stand-in.supabase.invalid";
  const dist = resolve("app/dist"), draftKey = "dp.ownerSetup.v1."+owner.id+"."+business;
  const types = {".js":"text/javascript",".css":"text/css",".html":"text/html",".woff2":"font/woff2",".svg":"image/svg+xml",".png":"image/png"};
  const browser=await chromium.launch({channel:"chrome",headless:true});
  try {
    const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
    const page=await ctx.newPage(), errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await ctx.routeWebSocket("**/*",socket=>socket.close());
    const preview = "https://deploy-preview-87--detailplatform-admin-test.netlify.app";
    let generations=0, currentReview=review, activeOrigin=app;
    async function respond(route) {
      const request=route.request(), u=new URL(request.url()), path=u.pathname;
      if(u.origin===activeOrigin) {
        const file=resolve(dist,"."+(/^\/ex[1-5]\/?$/.test(path) ? path.replace(/\/$/,"")+"/index.html" : !extname(path)?"/index.html":path));
        assert.ok(file.startsWith(dist+sep));
        try{return await route.fulfill({body:await readFile(file),contentType:types[extname(file)]||"application/octet-stream"});}
        catch {return route.fulfill({status:404,body:""});}
      }
      if(u.origin!==api) { if(u.hostname.endsWith(".example")) throw Error("Unexpected website request"); return route.abort(); }
      const headers={"access-control-allow-origin":activeOrigin,"access-control-allow-headers":"*","access-control-allow-methods":"GET, POST, OPTIONS, HEAD"};
      const reply=(body,status=200)=>route.fulfill({status,headers,contentType:"application/json",body:JSON.stringify(body)});
      if(request.method()==="OPTIONS")return reply({});
      if(path.startsWith("/auth/v1/")){
        const sub=path.slice(8);
        if (!["/user","/token","/.well-known/jwks.json"].includes(sub)) return reply({},404);
        const r=await http(auth+sub+u.search,{method:request.method(),headers:{
          "content-type":"application/json",authorization:request.headers().authorization||""},
          ...(request.postData()?{body:request.postData()}:{})});
        return reply(await r.json(),r.status);
      }
      if(path.endsWith("/owner-draft") || path.endsWith("/owner-intake-suggestions")){
        assert.equal(request.headers().origin,activeOrigin);
        const token=(request.headers().authorization||"").replace(/^Bearer /,"");
        const body=request.postDataJSON(), isReview=path.endsWith("/owner-intake-suggestions");
        if(body.action==="suggest"){assert.ok(isReview);generations++;}
        const r=await call(isReview?currentReview:manual,token,body,activeOrigin);
        assert.ok(!JSON.stringify(r.data).includes(dummyKey) && !JSON.stringify(r.data).includes(wrap));
        return reply(r.data,r.status);
      }
      if(path.startsWith("/rest/v1/") && ["HEAD","GET"].includes(request.method())){
        const name=path.split("/").pop(), row=name==="business_users"?{business_id:business,role:"owner",permissions:[],businesses:{name:"Fixture"}}:
          name==="businesses"?{id:business,slug:"fixture",name:"Fictional shop",status:"paused",awaiting_first_payment:true}:
          name==="business_settings"?{business_id:business,setup:{seen:false,dismissed:false}}:null;
        return reply((request.headers().accept||"").includes("vnd.pgrst.object")?row:row?[row]:[]);
      }
      if (request.method()==="POST") throw Error("Unexpected write: "+path);
      return reply({error:"unavailable"},404);
    }
    await ctx.route("**/*",route=>respond(route).catch(async error=>{
      errors.push(error.message.split("\n")[0]);
      await route.abort().catch(()=>{});
    }));
    await page.goto(app+"/app");
    await page.locator('input[type="email"]').fill(owner.email);
    await page.locator('input[type="password"]').fill(owner.password);
    const button=(name,scope=page)=>scope.getByRole("button",{name,exact:true});
    await button("Sign in").click();
    const form=page.locator(".shop-questions");
    await form.getByLabel("Business name").fill("Fictional River Detail");
    const nav=form.locator(".sq-index details");
    async function chapter(label) {
      if(!await nav.evaluate(el=>el.open)) await nav.locator("summary").click();
      await button(label,nav).click();
    }
    await chapter("Existing website");
    await form.getByLabel("Website address").fill("https://river.example");
    await form.getByLabel("Text from your website or business notes").fill("Keep this second note private.");
    await chapter("Services and packages");
    await form.getByLabel("Describe your services and packages").fill("We serve Mesa. Our tagline is Care by hand.");
    await button("Review setup",form).click();
    const save=button("Save draft on this device",form);
    await save.click();await form.getByText("Draft saved on this device.",{exact:true}).waitFor();
    const saved=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),draftKey);
    const before=await saved();
    const panel=form.locator(".draft-suggestions");
    const send=button("Send selected notes to Gemini",panel);
    assert.equal(await send.isEnabled(),false);
    assert.equal(await panel.getByRole("checkbox",{name:/Keep this second note private/}).isChecked(),false);
    await panel.getByRole("checkbox",{name:/Describe your services/}).check();
    await send.click();
    const area=panel.getByRole("checkbox",{name:/Cities or service area/});
    await area.waitFor();
    const pictures=resolve("out/reviewed-setup-handoff");await mkdir(pictures,{recursive:true});
    for(const [width,height] of [[1440,900],[768,1024],[390,844]]) {
      await page.setViewportSize({width,height});await panel.locator("h2").scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.screenshot({path:resolve(pictures,"review-"+width+".png")});
    }
    assert.equal(await area.isChecked(),false);
    assert.equal(await panel.getByRole("checkbox",{name:/Tagline/}).isChecked(),false);
    assert.deepEqual(await saved(),before);
    await area.check();
    await button("Use selected answers",panel).click();
    assert.deepEqual(await saved(),before);
    await save.click();await form.getByText("Draft saved on this device.",{exact:true}).waitFor();
    assert.deepEqual(await saved(),{...before,service_area:"Mesa"});
    currentReview=off;
    await page.reload();await form.getByLabel("Business name").waitFor();
    await button("Review setup",form).click();
    assert.equal(await panel.count(),0);
    const summary=form.locator("details").filter({has:page.getByText("Shop answers your website can reuse",{exact:true})});
    await summary.locator("summary").click();await summary.getByText("Mesa",{exact:true}).waitFor();
    await button("Website draft").click();
    const site=page.locator(".intake");
    const address=site.getByRole("textbox",{name:"Your current website"});
    assert.equal(await address.inputValue(),"https://river.example/");
    await site.getByText("Website address from your saved shop setup.").waitFor();
    await address.fill("https://custom.example");
    await button("Save website draft",site).click();
    await site.getByText("Draft saved on this device.",{exact:true}).waitFor();
    await button("Continue",site).click();
    for (let i=0;i<5;i++) {
      await button("No strong feeling",site).click();
      await button("Continue",site).click();
    }
    await button("Add a website",site).click();
    const inspiration=site.locator('input[type="url"]').first();
    await inspiration.fill("https://inspiration.example");
    await button("Continue",site).click();
    await site.getByRole("heading",{name:"You",exact:true}).waitFor();
    await button("Continue",site).click();
    await site.getByRole("heading",{name:"What you do, and where",exact:true}).waitFor();
    await site.locator("input,textarea").evaluateAll(nodes=>{if(!nodes.some(n=>n.value==="Mesa")) throw Error("Saved city missing from website form");});
    const town=site.locator("input,textarea").filter({visible:true});
    const index=await town.evaluateAll(nodes=>nodes.findIndex(n=>n.value==="Mesa"));
    assert.ok(index>=0);await town.nth(index).fill("");
    await button("Save website draft",site).click();await site.getByText("Draft saved on this device.",{exact:true}).waitFor();
    const websiteKey = draftKey + ".website";
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k) || "{}").edited?.A4 === "", websiteKey);
    await page.reload();await form.getByLabel("Business name").waitFor();await button("Website draft").click();
    const city=site.getByRole("textbox",{name:"Which towns should the site say you cover?"});
    try { await city.waitFor({timeout:10000}); }
    catch(e) {
      console.log("Fictional resume diagnostic",await page.locator("h1,h2,[role=alert]").allTextContents(), await page.evaluate(k=>JSON.parse(localStorage.getItem(k)||"{}").step,websiteKey),errors);
      throw e;
    }
    assert.equal(await site.locator("input,textarea").evaluateAll(nodes=>nodes.some(n=>n.value==="Mesa")),false);
    assert.equal((await saved()).service_area,"Mesa");
    for(let i=0;i<8;i++) await site.getByRole("button",{name:"Back",exact:true}).click();
    assert.equal(await address.inputValue(),"https://custom.example");
    assert.equal(await site.getByText("Website address from your saved shop setup.").count(),0);
    await site.getByRole("heading",{name:"Let's build your website."}).waitFor();
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k) || "{}").step === 0, websiteKey);
    // Model an intentional edit by the previous frontend, whose website draft used only the legacy key.
    await page.evaluate(k => {
      const value=JSON.parse(localStorage.getItem(k));
      value.edited.oldsite="https://previous.example";
      localStorage.setItem(k,JSON.stringify(value));
    },websiteKey);
    await page.reload();await form.getByLabel("Business name").waitFor();await button("Website draft").click();
    await page.getByRole("heading",{name:"Choose a draft to continue"}).waitFor();
    const legacy=page.locator("details").filter({has:page.getByText("Previous app's answers",{exact:true})});
    await legacy.locator("summary").click();await legacy.getByText("https://previous.example",{exact:true}).waitFor();
    await button("Use previous app's answers").click();assert.equal(await address.inputValue(),"https://previous.example");
    await button("Save website draft",site).click();await site.getByText("Draft saved on this device.",{exact:true}).waitFor();
    assert.equal(generations,1);
    const kept=await saved();
    currentReview=sample;activeOrigin=preview;
    await page.goto(preview+"/app");
    await page.locator('input[type="email"]').fill(owner.email);
    await page.locator('input[type="password"]').fill(owner.password);
    await button("Sign in").click();await form.getByLabel("Business name").waitFor();await button("Review setup",form).click();
    await panel.getByText("Sample check. Only the fictional note below can be sent.").waitFor();
    assert.equal(await panel.getByRole("checkbox").count(),1);
    assert.equal(await send.isEnabled(),false);
    await panel.getByRole("checkbox").check();await send.click();
    await panel.getByRole("heading",{name:"Suggested settings"}).waitFor();
    assert.equal(await panel.getByRole("checkbox",{name:/Cities or service area.*Mesa/}).count(),1);
    assert.equal(await panel.getByRole("checkbox",{name:/Tagline.*Care by hand/}).count(),1);
    assert.equal(await button("Use selected answers",panel).isEnabled(),false);
    assert.equal(await saved(),null);
    currentReview=failed;activeOrigin=app;
    await page.goto(app+"/app");await form.getByLabel("Business name").waitFor();await button("Review setup",form).click();
    await panel.getByRole("checkbox",{name:/We serve Mesa/}).check();await send.click();
    await panel.getByRole("status").filter({hasText:/continue manually/i}).waitFor();
    assert.deepEqual(await saved(),kept);
    assert.equal(generations,3);assert.deepEqual(errors,[]);
    console.log("Owner /app: selected note only; 2 proposed, 1 approved; explicit draft save; manual reopening with review off; website city prefill, deliberate blank and independent website address survived reload.");
  } finally {await browser.close();}
}
