import * as db from "../db";
import * as drama from "../employees/drama";
import * as S from "./store";
import * as SB from "./storyboard";
import * as V from "./video";

/**
 * The Content Studio panel shown inside ChatGPT or Claude (2026-12-20).
 *
 * Ashley's rule: a member makes an episode from the chat where their series already lives, and
 * sees it arrive in Content Studio without leaving that chat. show_episode returns what this
 * panel draws: the series, the storyboard, how many pictures are in, and the pictures themselves.
 * The panel is one small page (an MCP Apps resource) with no outside scripts. It reads the tool
 * result, asks again every few seconds until every picture is in, and opens Content Studio for
 * the review. Pictures load from this server only, through six-hour signed links.
 */

export const PANEL_URI = "ui://content-studio/episode.html";
export const PANEL_MIME = "text/html;profile=mcp-app";

/** What the panel shows for one of the member's episodes, or null. */
export function panelFor(loc: string, id: unknown, base: string) {
  const o = SB.own(loc, id);
  if (!o) return null;
  const e = S.entry(loc);
  const x = (e.ai?.episodes || {})[String(o.id)] || {};
  const series = V.seriesOf(e);
  const plan = drama.scenePlanOf(o.ep);
  const shots = drama.shotsOf(o.ep);
  const cast = plan.sceneCast ?? [];
  const link = (f?: string | null) => { const u = V.mediaUrl(o.orgId, f); return u ? `${base}${u}` : null; };
  const m = SB.missing(o.ep);
  const scenes = new Set(shots.map((s) => s.scene || 1)).size;
  return {
    episode_id: o.id,
    title: x.title || o.ep.title,
    series: series.name,
    first: !!x.first,
    shape: (plan.ratio ?? "9:16").replace(":", " / "),
    seconds: shots.reduce((t, s) => t + s.seconds, 0),
    scenes, shots: shots.length, shotsSaved: shots.length - m.shots.length,
    characters: cast.length, charactersSaved: cast.length - m.cast.length,
    state: V.stateOf(db.getDramaEpisode(o.id, o.orgId)!, x),
    pictures: [...cast.map((c) => ({ label: c.name, url: link(c.portrait) })), ...shots.map((s) => ({ label: `Shot ${s.n}`, url: link(s.stillUrl) }))],
    review: `${base}/studio?tab=ai&episode=${o.id}`,
  };
}
export type Panel = NonNullable<ReturnType<typeof panelFor>>;

/** The same thing in words, for the model and for apps that do not draw panels. */
export function panelText(p: Panel) {
  const left = p.shots - p.shotsSaved + (p.characters - p.charactersSaved);
  return [
    `"${p.title}" in the series ${p.series}: ${p.scenes} ${p.scenes === 1 ? "scene" : "scenes"}, ${p.shots} ${p.shots === 1 ? "shot" : "shots"}, ${p.seconds} seconds.`,
    `Character pictures: ${p.charactersSaved} of ${p.characters} saved. Shot pictures: ${p.shotsSaved} of ${p.shots} saved.`,
    left ? "Keep sending the missing pictures." : `Every picture is in. The member reviews and approves it here: ${p.review}`,
  ].join("\n");
}

/** The panel page. Plain HTML, CSS and script; nothing is loaded from anywhere but this server's pictures. */
export function panelHtml() {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--ink:#0d1f1a;--muted:#4a5f57;--line:#d5dcd8;--paper:#fff;--soft:#e9f4ee;--accent:#165944}
@media(prefers-color-scheme:dark){:root{--ink:#fff;--muted:#c9d6d0;--line:#34453f;--paper:#14211d;--soft:#1c342c;--accent:#7fd3ad}}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 Inter,-apple-system,"Segoe UI",Arial,sans-serif;color:var(--ink);background:var(--paper)}
.w{padding:16px}.top{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
h2{margin:0;font-size:17px}.muted{color:var(--muted);font-size:12.5px}
.check{display:grid;gap:8px;margin-top:12px}
.check>div{display:flex;align-items:center;gap:12px;padding:11px 12px;border:1px solid var(--line);border-radius:9px}
.check i{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;flex:none;font-style:normal;font-weight:700;font-size:12px;border:1px solid var(--line);color:var(--muted)}
.check i.ok{background:#165944;border-color:#165944;color:#fff}.check i.now{background:var(--soft);border-color:#479278;color:var(--accent)}
.check b{display:block;font-size:13px}.check small{display:block;color:var(--muted);font-size:12px;margin-top:2px}
.bar{height:6px;background:var(--line);border-radius:4px;overflow:hidden;margin-top:6px;width:220px;max-width:100%}.bar span{display:block;height:100%;background:#3a9b70}
.pics{display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:6px;margin-top:12px}
.pics>div{border-radius:6px;overflow:hidden;background:#13251f;position:relative}
.pics img{width:100%;height:100%;object-fit:cover;display:block}
.pics span{position:absolute;inset:0;display:grid;place-items:center;color:#cfe6da;font-size:10px;font-weight:600;text-align:center;padding:2px;border:1px dashed #4d6d62;border-radius:6px}
.act{margin-top:14px}button{font:inherit;font-weight:600;font-size:13px;border:0;border-radius:8px;padding:10px 16px;background:#165944;color:#fff;cursor:pointer}
</style></head><body><div class="w" id="root"><p class="muted">Loading...</p></div>
<script>
(function(){
var root=document.getElementById('root'),last=null,timer=null,tries=0,n=1,pend={};
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function rpc(method,params){var id=n++;try{window.parent.postMessage({jsonrpc:'2.0',id:id,method:method,params:params||{}},'*')}catch(e){}return new Promise(function(r){pend[id]=r;setTimeout(function(){if(pend[id]){delete pend[id];r(null)}},15000)})}
function note(method,params){try{window.parent.postMessage({jsonrpc:'2.0',method:method,params:params||{}},'*')}catch(e){}}
function call(name,args){if(window.openai&&window.openai.callTool)return window.openai.callTool(name,args);return rpc('tools/call',{name:name,arguments:args})}
function openLink(url){if(window.openai&&window.openai.openExternal)return window.openai.openExternal({href:url});rpc('ui/open-link',{url:url}).then(function(r){if(r===null)window.open(url,'_blank')})}
function row(state,num,title,sub,bar){return '<div><i class="'+state+'">'+(state==='ok'?'&#10003;':num)+'</i><div><b>'+esc(title)+'</b><small>'+esc(sub)+'</small>'+(bar==null?'':'<div class="bar"><span style="width:'+bar+'%"></span></div>')+'</div></div>'}
function render(d){
  if(!d||!d.episode_id)return;last=d;
  var charsDone=d.charactersSaved>=d.characters,shotsDone=d.shots>0&&d.shotsSaved>=d.shots,done=charsDone&&shotsDone;
  var h='<div class="top"><h2>'+esc(d.title)+'</h2><span class="muted">'+esc(d.series)+' \\u00b7 '+d.seconds+' seconds</span></div><div class="check">';
  h+=row(charsDone?'ok':'now',1,d.first?'Series saved':'Your saved series',d.series+' \\u00b7 '+(charsDone?(d.first?d.characters+' characters with their pictures':'same cast, same pictures'):d.charactersSaved+' of '+d.characters+' character pictures saved'));
  h+=row(d.shots?'ok':'now',2,'Storyboard saved',d.shots?d.scenes+(d.scenes===1?' scene':' scenes')+' \\u00b7 '+d.shots+(d.shots===1?' shot':' shots')+' \\u00b7 '+d.seconds+' seconds':'Waiting for the storyboard');
  h+=row(shotsDone?'ok':d.shots?'now':'',3,'Shot pictures',d.shotsSaved+' of '+d.shots+' saved',shotsDone||!d.shots?null:Math.round(d.shotsSaved/d.shots*100));
  h+=row(done?'now':'',4,'Your review',done?'Approve each scene, then make the video':'Opens when every picture is saved');
  h+='</div><div class="pics">';
  for(var i=0;i<d.pictures.length;i++){var p=d.pictures[i];h+='<div style="aspect-ratio:'+esc(d.shape)+'">'+(p.url?'<img src="'+esc(p.url)+'" alt="'+esc(p.label)+'">':'<span>'+esc(p.label)+'</span>')+'</div>'}
  h+='</div>'+(done?'<div class="act"><button id="go">Review storyboard</button></div>':'');
  root.innerHTML=h;
  var go=document.getElementById('go');if(go)go.onclick=function(){openLink(d.review)};
  note('ui/notifications/size-changed',{width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight});
  if(done){clearInterval(timer);timer=null}else if(!timer){timer=setInterval(function(){if(++tries>150||!last){clearInterval(timer);timer=null;return}Promise.resolve(call('show_episode',{episode_id:last.episode_id})).then(got).catch(function(){})},6000)}
}
function got(r){if(!r)return;render(r.structuredContent||(r.result&&r.result.structuredContent)||r)}
window.addEventListener('message',function(e){
  if(e.source!==window.parent)return;var m=e.data;if(!m||m.jsonrpc!=='2.0')return;
  if(m.id!=null&&pend[m.id]){var f=pend[m.id];delete pend[m.id];f(m.result===undefined?null:m.result);return}
  if(m.method==='ui/notifications/tool-result')got(m.params);
});
if(window.openai&&window.openai.toolOutput)got(window.openai.toolOutput);
window.addEventListener('openai:set_globals',function(){if(window.openai&&window.openai.toolOutput)got(window.openai.toolOutput)});
rpc('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'leaddash-content-studio',version:'1.0.0'},appCapabilities:{}}).then(function(){note('ui/notifications/initialized')});
})();
</script></body></html>`;
}
