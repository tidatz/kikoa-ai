import { fileContext } from "../server/engine/context.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createProjectImage, imageDownload, imagePath, imagePathValid, imagePilotSlot, supportedImageProject } from "../server/ai/project-image.ts";
import { serveProjectFiles } from "../server/infra/serve-project.ts";

const fixture = "UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoMAAwAAUAmJaACdLoB+AADsAD+8MQL/yC5YXXI1/7Kx9Kx9Kx+vQAA";
const sample = async () => ({ data: [{ b64_json: fixture }] });
const nonce = "3fd912a7-6806-4d4f-9183-8141f50ca259";

test("image pilot is off by default, and only exact user & project can use an explicit configured slot", () => {
  const origin="https://deploy-preview-77--fixture.netlify.app";
  const env = { KIKOA_IMAGE_PILOT_ENABLED:"true", KIKOA_IMAGE_PILOT_SLOT:"sample_slot", KIKOA_IMAGE_PILOT_USER_ID:"owner",
    KIKOA_IMAGE_PILOT_PROJECT_ID:"project", KIKOA_IMAGE_OPENAI_KEY:"fixture", KIKOA_IMAGE_PILOT_ORIGIN:origin };
  assert.equal(imagePilotSlot("owner", "project", origin, {}), null);
  assert.equal(imagePilotSlot("owner", "project", origin, env), "sample_slot");
  assert.equal(imagePilotSlot("owner", "other", origin, env), null);
  assert.equal(imagePilotSlot("outsider", "project", origin, env), null);
  assert.equal(imagePilotSlot("owner", "project", origin, {...env, KIKOA_IMAGE_OPENAI_KEY:""}),null);
  assert.equal(imagePilotSlot("owner", "project", origin, {...env, KIKOA_IMAGE_PILOT_SLOT:""}),null);
  assert.equal(imagePilotSlot("owner", "project", "https://fixture.netlify.app", {...env, KIKOA_IMAGE_PILOT_ORIGIN:"https://fixture.netlify.app"}),null);
  assert.equal(supportedImageProject("vite-react"),false);
  assert.equal(supportedImageProject("static-supabase"),true);
});
test("exactly one moderated WebP, returns safe usable bitmap in a portable project asset", async () => {
  const svg = await createProjectImage(async body => {
    assert.deepEqual(body, {model:"gpt-image-2.6-flare",prompt:"Picha pana ya duka",n:1,size:"1536x1024",quality:"low",output_format:"webp",output_compression:65,moderation:"auto"});
    return sample();
  }, "Picha pana ya duka", "landscape");
  assert.match(svg, /width="1536" height="1024"/);
  assert.doesNotMatch(svg,/Picha pana|script/);
  assert.equal(imageDownload(svg)?.toString("base64"),fixture);
  const path=imagePath(nonce);
  assert.equal(imagePathValid(path),true);
  assert.equal(imagePathValid("../"+path),false);
  const response=serveProjectFiles({[path]:svg},path,{sandboxed:true,cache:"no-store"});
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-type"),"image/svg+xml");
  assert.equal(await response.text(),svg);
  const view = fileContext({[path]:svg,"index.html":"<h1>Photo</h1>"},[path,"index.html"],"use the new image",4096);
  assert.match(view.included[0],/reference this path/);
  assert.doesNotMatch(view.included.join(" "),/base64/);
  assert.ok(view.included[1].includes("<h1>Photo</h1>"));

});
test("invalid or oversized image, URL-only responses and arbitrary SVG fail closed", async () => {
  for(const b64_json of ["", "abc+====", Buffer.from("<script>").toString("base64"), fixture+"AAAA", "AAAA".repeat(120_000)]) {
    await assert.rejects(createProjectImage(async()=>({data:[{b64_json}]}),"test image","square"),/image|WebP/i);
  }
  await assert.rejects(createProjectImage(async()=>({data:[{},{}]}),"test image","portrait"),/exactly one/);
  const svg=await createProjectImage(sample,"test image","square");
  assert.equal(imageDownload(svg.replace("<image","<script/><image")),null);
  assert.equal(imageDownload(svg.replace('<image width','<image onload="x" width')),null);
  assert.equal(imageDownload('<svg><image href="https://example.com/"/></svg>'),null);
  await assert.rejects(createProjectImage(async()=>{throw Error("secret upstream message")},"test image","square"),
    (error:Error)=>/will not retry/.test(error.message)&&!error.message.includes("secret"));
});
