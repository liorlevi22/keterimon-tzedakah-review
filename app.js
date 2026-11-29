"use strict";
const el = (id) => document.getElementById(id);
const labels = {keep:"נשאר",archive:"לארכיון",recycle:"לסל המיחזור","":"טרם סומן"};
const data = {items:[], sections:{}, picks:{}, finished:false};
let section = "numbered", focus = "", currentPic = 0, queue = Promise.resolve(), timer, revision = 0;
let currentVariant = "";
let folder = "";
const values = new Map();
const modelInfo = new Map();
const modelParents = new Map();
const sourceInfo = id => modelInfo.get(id) || data.previousItems?.[id];
function previousChoiceTargets(id,pick){
  for(const source of [pick.sourceVariant,pick.variant,pick.previousFor,id]){
    if(!source)continue;
    if(modelParents.has(source))return [modelParents.get(source)];
    const targets=[data.aliases?.[source],...(data.relatedAliases?.[source]||[])].filter(Boolean);
    if(targets.length)return [...new Set(targets)];
  }
  return [];
}
const status = (text) => { el("status").textContent = text; };
function element(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}
function button(label, action, className = "") {
  const b = element("button", className, label);
  b.type = "button"; b.addEventListener("click", action);
  return b;
}
function mark(v) { return data.picks[v.id] || {decision:"",note:""}; }
function earlierPicks(v) {
  const ids=new Set([...Object.keys(data.aliases||{}),...Object.keys(data.relatedAliases||{}),...Object.keys(data.picks)]);
  return [...ids]
    .filter(old=>{
      const pick=data.picks[old];
      return old!==v.id && pick && (pick.decision || pick.note) && previousChoiceTargets(old,pick).includes(v.id);
    })
    .map(old=>{const pick=data.picks[old];return {id:old,...pick,code:sourceInfo(pick.sourceVariant||pick.variant||old)?.code||sourceInfo(old)?.code||""};});
}
const draftKey="keterimon-bank-review-v1";
let publishedCatalog;
function draft() { return JSON.parse(localStorage.getItem(draftKey) || '{"picks":{},"finished":false}'); }
function preserveRetiredVariantChoices() {
  const before=localStorage.getItem(draftKey);
  let changed=false;
  for(const item of data.items){
    const pick=data.picks[item.id];
    if(!pick?.variant)continue;
    const allowed=new Set(item.variants?.map(v=>v.id)||[item.id]);
    if(allowed.has(pick.variant))continue;
    const base=item.id+"::"+pick.variant+"::previous";
    let id=base,n=1;
    while(data.picks[id])id=base+"-"+n++;
    data.picks[id]={...pick,previousFor:item.id,sourceVariant:pick.variant};
    delete data.picks[item.id];changed=true;
  }
  if(changed){
    const state=draft();state.picks=data.picks;state.finished=false;data.finished=false;
    localStorage.setItem(draftKey,JSON.stringify(state));
    try{if(before && !localStorage.getItem(draftKey+"-before-source-migration"))localStorage.setItem(draftKey+"-before-source-migration",before);}catch(error){/* The complete prior choice remains in the main draft. */}
  }
}
function downloadDraft() {
  pending();
  queue.then(()=>{
    const state=draft();
    const indexed=new Map(data.items.map(v=>[v.id,v]));
    const items=Object.entries(state.picks).filter(([,v])=>v.decision||v.note)
      .map(([id,pick])=>{const previous=!!pick.previousFor||!indexed.has(id);const source=pick.sourceVariant||pick.variant||id;const v=sourceInfo(source)||sourceInfo(id);return {id,family:v?.section||"",folder:v?.group||"",code:v?.code||"",title:v?.title||"",previous,...pick};});
    const blob=new Blob([JSON.stringify({catalog:"Keterimon",finished:state.finished,items},null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const link=element("a");link.href=url;link.download="Keterimon-review.json";link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }).catch(error=>status(error.message));
}
async function request(path, method="GET", body) {
  if(path==="/api/catalog") {
    if(!publishedCatalog)publishedCatalog=fetch("./catalog.json?v=review-20261129-retained18").then(res=>{
      if(!res.ok)throw new Error("הגלריה לא נטענה");
      return res.json();
    });
    return publishedCatalog;
  }
  if(path.startsWith("/api/stats/")) return (await publishedCatalog).measurements[path.split("/").pop()];
  if(path==="/api/draft") return draft();
  const state=draft();
  if(path==="/api/pick" && method==="POST"){
    state.picks[body.id]={decision:body.decision,note:body.note,...(body.variant ? {variant:body.variant} : {})};
    state.finished=false;
  }else if(path==="/api/finish" && method==="POST"){
    state.finished=true;
  }else{
    throw new Error("הפעולה אינה זמינה");
  }
  localStorage.setItem(draftKey,JSON.stringify(state));
  return {saved:true};
}
window.addEventListener("DOMContentLoaded",()=>{
  const exportButton=button("הורדת הבחירות",downloadDraft);
  exportButton.id="exportChoices";
  exportButton.style.marginInlineStart="8px";
  el("finish").after(exportButton);
});

function pending() {
  if (!timer) return;
  clearTimeout(timer.timeout); save(timer.item); timer=null;
}
function save(v) {
  const version=++revision;
  const pick={...mark(v),id:v.id};
  status("שומר את הסימון…");
  queue=queue.catch(()=>{}).then(()=>request("/api/pick","POST",pick));
  queue.then(() => {if(version===revision) status("הסימון נשמר.");},
             err => {if(version===revision) status(err.message+" · אפשר לסמן שוב כדי לנסות שנית.");});
}
function choose(v,d) {
  pending();
  const all=listed();
  const index=all.findIndex(item=>item.id===v.id);
  data.picks[v.id]={...mark(v),decision:d,...(d && v.variants?.length ? {variant:currentVariant||v.variants[0].id} : {})}; data.finished=false;
  save(v);
  const next=d && index>=0 ? all.slice(index+1).find(item=>!mark(item).decision) : null;
  if(next) go(next.id,true);
  else {renderCard(); populate();status(d ? "הבחירה נשמרת. הגעת לסוף התיקייה." : "הסימון בוטל.");}
}
function sectionItems() {return data.items.filter(v=>v.section===section && (!folder || v.group===folder));}
function listed() {
  const query=el("search").value.trim().toLocaleLowerCase("he");
  return sectionItems().filter(v=>(v.title+" "+v.code+" "+v.about).toLocaleLowerCase("he").includes(query) &&
    (!el("undecided").checked || (!v.locked && !mark(v).decision)));
}
function go(id,scroll=false) {
  pending(); focus=id; currentPic=0; currentVariant=data.picks[id]?.variant||""; renderCard(); populate();
  if(scroll) el("card").scrollIntoView({block:"start"});
}
function populate() {
  const all=listed(); const selected=sectionItems();
  const groups=[...new Set(data.items.filter(v=>v.section===section).map(v=>v.group).filter(Boolean))];
  const groupSelect=el("folder");
  groupSelect.replaceChildren(...[["","כל התיקיות"],...groups.map(name=>[name,name])].map(([id,name])=>{const o=element("option","",name);o.value=id;return o;}));
  groupSelect.value=folder;
  const counts={keep:0,archive:0,recycle:0};
  selected.forEach(v=>{const d=mark(v).decision;if(d)counts[d]++;});
  const count=counts.keep+counts.archive+counts.recycle;
  el("counts").textContent=section==="final"?"לעיון · הגרסאות שאושרו":`${count} מתוך ${selected.length} סומנו · ${counts.keep} נשארו · ${counts.archive} לארכיון · ${counts.recycle} לסל`;
  el("prog").style.width=(section==="final"?100:100*count/Math.max(1,selected.length))+"%";
  el("pos").textContent=`${all.length} דגמים בתצוגה`;
  const list=el("rows"); list.replaceChildren();
  all.forEach(v=>{
    const b=button("",()=>go(v.id,true),"row");
    if (v.id===focus) b.setAttribute("aria-current","true");
    b.append(element("span","n",v.code),element("span","rowtitle",v.title),element("span","chip "+(mark(v).decision||"open"),v.locked?"סופי":labels[mark(v).decision]));
    list.append(b);
  });
  if(!all.length) list.append(element("p","blurb","אין דגמים מתאימים לחיפוש הזה."));
  el("jump").replaceChildren(...all.map(v=>{const o=element("option","",v.code+" · "+v.title);o.value=v.id;return o;}));
  if(all.some(v=>v.id===focus)) el("jump").value=focus;
  const i=all.findIndex(v=>v.id===focus);
  el("prev").disabled=i<=0;
  el("next").disabled=i<0||i===all.length-1;
  el("finish").textContent=data.finished?"הסינון סומן כמוכן לבדיקה":"סיימתי לסמן";
  el("finish").disabled=data.finished||!Object.values(data.picks).some(p=>p.decision);
}
function statBlock(v, stats) {
  const block=el("readings");
  if(!block) return;
  const toHours= (x) => { const mins=Math.round(x*60);return `${Math.floor(mins/60)}:${String(mins%60).padStart(2,"0")}`; };
  const info = [
    ["זמן הדפסה",v.hours ? (v.time_source==="הערכה"?"כ־":"")+toHours(v.hours)+" שעות" : "טרם תועד"],
    [stats.height ? "גובה גוף" : "מידה מרבית",stats.height || v.max_size ? (stats.height || v.max_size)+" מ״מ" : "טרם נמדדה"],
    ["משקל",stats.grams ? (stats.grams_how==="הערכה"?"כ־":"")+stats.grams+" גרם" : "טרם נמדד"],
    ["עלות ייצור",stats.cost != null ? (stats.grams_how==="הערכה"||v.time_source==="הערכה"?"כ־":"")+stats.cost.toFixed(2)+" ₪" : "חסר זמן או משקל"]
  ];
  block.replaceChildren(...info.map(([title,value])=>{const n=element("div");n.append(element("dt","",title),element("dd","",value));return n;}));
}
function renderCard() {
  const v=data.items.find(x=>x.id===focus);
  const card=el("card"); card.replaceChildren();
  if(!v) return;
  const variant=v.variants?.find(x=>x.id===currentVariant) || v.variants?.[0];
  const shown=variant ? {...v,...variant} : v;
  const photo=shown.pics[currentPic]||shown.pics[0];
  const stage=element("div","stage");
  const photoButton=button("",()=>{el("zoomImage").src=photo.src;el("zoomImage").alt=v.title+" · "+photo.label;el("zoom").showModal();},"openphoto");
  photoButton.setAttribute("aria-label","הגדלת תמונה · "+photo.label);
  const im=element("img");im.src=photo.src;im.alt=v.title+" · "+photo.label;
  if(photo.label==="אין תמונה") stage.append(element("p","missing-photo","לא נמצאה תמונה לתיקייה הזאת"));
  im.onerror=()=>stage.replaceChildren(element("p","blurb","אין תצוגה זמינה לקובץ הזה."));
  photoButton.append(im); stage.append(photoButton);
  const body=element("div","body");
  const header=element("div","vid");
  header.append(element("div","",v.code),element("span","chip "+(mark(v).decision||"open"),v.locked?"גרסה סופית":labels[mark(v).decision]));
  body.append(header,element("h2","model-title",v.title));
  if(v.variants?.length){
    const labelText=v.variant_label||"מידה וסוג סגירה";
    const label=element("label","note",labelText);
    const select=element("select");select.setAttribute("aria-label","בחירת "+labelText);
    v.variants.forEach(opt=>{const node=element("option","",opt.label+" · "+opt.code);node.value=opt.id;select.append(node);});
    select.value=shown.id;
    select.addEventListener("change",()=>{
      currentVariant=select.value;currentPic=0;
      renderCard();
    });
    label.append(select);body.append(label);
    const savedVariant=v.variants.find(opt=>opt.id===mark(v).variant);
    if(mark(v).decision && !savedVariant)
      body.append(element("p","blurb","הסימון הקודם נשמר ללא גרסה מזוהה. כדי לשייך אותו לגרסה מסוימת יש לבחור החלטה מחדש."));
    if(mark(v).decision && savedVariant && savedVariant.id!==shown.id)
      body.append(element("p","blurb",`הסימון הקודם שייך לגרסה: ${savedVariant.label} · ${savedVariant.code}. כדי לסמן את הגרסה המוצגת יש לבחור החלטה מחדש.`));
  }
  const pictures=element("div","tabs");
  const seenLabels=new Set();
  shown.pics.forEach((p,i)=>{
    const label=seenLabels.has(p.label)?p.label+" נוסף":p.label;
    seenLabels.add(p.label);
    const b=button(label,()=>{currentPic=i;renderCard();});
    b.setAttribute("aria-pressed",String(currentPic===i));pictures.append(b);
  });
  const stats=element("dl","stats");stats.id="readings";
  body.append(element("p","blurb",shown.about),stats);
  const oldPicks=earlierPicks(v);
  if(oldPicks.length){
    const notice=element("div","previous-picks");
    notice.append(element("b","","סימונים קודמים שקשורים לפריט הזה"));
    for(const old of oldPicks){
      notice.append(element("p","",`${old.code ? old.code+" · " : ""}${labels[old.decision] || "הערה"}${old.note ? " · "+old.note : ""}`));
    }
    notice.append(element("p","","אפשר לבחור מחדש עבור הגרסה שמוצגת."));
    body.append(notice);
  }
  if(!v.locked){
    const field=element("label","note","הערה לדגם");
    const note=element("textarea");note.rows=2;note.value=mark(v).note;note.maxLength=2500;note.placeholder="מה לשמור או לתקן";
    note.addEventListener("input",()=>{
      data.picks[v.id]={...mark(v),note:note.value};
      if(data.finished){data.finished=false;populate();}
      if(timer) clearTimeout(timer.timeout);
      timer={item:v,timeout:setTimeout(pending,340)};
    });
    field.append(note);
    const actions=element("div","decide");
    for(const d of ["keep","archive","recycle"]){
      const b=button(labels[d],()=>choose(v,d),d);
      b.setAttribute("aria-pressed",String(d===mark(v).decision && (!v.variants?.length || mark(v).variant===shown.id)));actions.append(b);
    }
    if(mark(v).decision) actions.append(button("בטל סימון",()=>choose(v,""),"undo"));
    body.append(field,actions);
  }
  const gallery=element("div","gallery");gallery.append(stage,pictures);
  card.append(gallery,body);
  statBlock(shown,values.get(shown.id)||shown);
  if (!values.has(shown.id)) request("/api/stats/"+shown.id).then(s=>{values.set(shown.id,s);if(v.id===focus && (!currentVariant || currentVariant===shown.id))statBlock(shown,s);}).catch(()=>{});
}
async function boot() {
  try {
    const [catalog,draft]=await Promise.all([request("/api/catalog"),request("/api/draft")]);
    Object.assign(data,catalog,draft);
    for(const item of data.items){
      modelInfo.set(item.id,item);
      modelParents.set(item.id,item.id);
      for(const option of item.variants||[]){modelInfo.set(option.id,{...item,...option,title:option.title||item.title});modelParents.set(option.id,item.id);}
    }
    preserveRetiredVariantChoices();
    const excluded=new Set(data.excludedFromReview||[]);
    data.items=data.items.filter(item=>!excluded.has(item.id));
    if(!data.sections[section]) section=Object.keys(data.sections)[0];
    for (const [id,label] of Object.entries(data.sections)) {
      const n=section === id ? sectionItems().length : data.items.filter(v=>v.section===id).length;
      const b=button(`${label} (${n})`,()=>{
        pending();section=id;folder="";el("search").value="";el("undecided").checked=false;
        el("familyTitle").textContent=label;
        el("groups").querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.section===section)));
        go(sectionItems()[0]?.id);
      });
      b.dataset.section=id;b.setAttribute("aria-pressed",String(id===section));el("groups").append(b);
    }
    for(const k of ["search","undecided"]) el(k).addEventListener("input",()=>{if(!listed().some(v=>v.id===focus))go(listed()[0]?.id);else populate();});
    el("jump").addEventListener("change",()=>go(el("jump").value));
    el("folder").addEventListener("change",()=>{folder=el("folder").value;go(listed()[0]?.id);});
    el("next").addEventListener("click",()=>go(listed()[listed().findIndex(v=>v.id===focus)+1]?.id,true));
    el("prev").addEventListener("click",()=>go(listed()[listed().findIndex(v=>v.id===focus)-1]?.id,true));
    el("finish").addEventListener("click",async()=>{
      pending();
      try{await queue;await request("/api/finish","POST",{});data.finished=true;populate();status("הסימונים סומנו כמוכנים לבדיקה. אפשר להמשיך לעדכן.");}
      catch(e){status(e.message);}
    });
    el("closeZoom").addEventListener("click",()=>el("zoom").close());
    go(sectionItems()[0]?.id);
  } catch(e){status(e.message);}
}
boot();
