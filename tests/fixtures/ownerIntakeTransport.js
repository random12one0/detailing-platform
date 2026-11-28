// Preloaded only in a disposable Edge process on an internal Docker network.
const transport = globalThis.fetch.bind(globalThis);
const platform = "https://txskfjumploppqajbmxx.supabase.co";
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const u = new URL(request.url);
  if (u.origin === platform) {
    const isAuth = u.pathname === "/auth/v1/user";
    if (!isAuth && !u.pathname.startsWith("/rest/v1/")) throw Error("Denied fixture path");
    const service = isAuth ? "http://auth:9999" : "http://rest:3000";
    return transport(new Request(service + u.pathname.replace(isAuth ? "/auth/v1" : "/rest/v1", "") + u.search, request), {redirect:"error"});
  }
  if (request.url !== "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent" ||
      request.method !== "POST" || request.headers.get("x-goog-api-key") !== Deno.env.get("FIXTURE_EXPECTED_KEY")) {
    throw Error("Denied fixture transport");
  }
  const body = await request.json();
  if (body.store !== false || Object.hasOwn(body.generationConfig ?? {}, "store")) throw Error("Missing request-level storage opt-out");
  if (body.tools || !body.generationConfig?.responseJsonSchema) throw Error("Unexpected provider request");
  console.log("LOCAL_GEMINI_ATTEMPT");
  if (["review","sample"].includes(Deno.env.get("OWNER_INTAKE_NOTES_MODE"))) {
    if (Deno.env.get("OWNER_INTAKE_NOTES_MODE")==="sample" && body.generationConfig.maxOutputTokens !== 2200) throw Error("Sample budget");
    if (Deno.env.get("FIXTURE_PROVIDER_UNAVAILABLE")==="1") return Response.json({}, {status:503});
    const {answers} = JSON.parse(body.contents[0].parts[0].text);
    if (Object.keys(answers).join() !== "menu_notes" || answers.menu_notes !== "We serve Mesa. Our tagline is Care by hand.")
      throw Error("Unexpected selected notes");
    const rows=[["service_area","Mesa","We serve Mesa."],["tagline","Care by hand","Our tagline is Care by hand."]];
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({
      suggestions:rows.map(([key,value,quote])=>({key,json_value:JSON.stringify(value),quote,url:""}))
    })}]}}]});
  }
  throw Error("Unexpected sample mode");
};
