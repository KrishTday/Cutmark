"use client";
import {useCallback,useEffect,useMemo,useRef,useState,type CSSProperties} from "react";
import SimpleTimeline from "./SimpleTimeline";
import TimeField from "./TimeField";
import {createHistory,editReducer,type EditAction,type EditDecisions} from "@/lib/editable-project";
import {deleteSavedProject,listSavedProjects,loadSavedProject,saveProject,type SavedProject,type SavedProjectSummary} from "@/lib/project-history";
import {simpleDecisions,usesExtendedTools} from "@/lib/simple-project";
import {formatTime,mapCuesToOutput,validateRange,validateSequence} from "@/lib/timing";
import {parseCaptions,serializeCaptions,serializeSubRip,isSubtitleInterval,type CaptionCue} from "@/lib/captions";
import {probeMedia,validateOutput,lastIncludedFrame,type MediaMetadata} from "@/lib/media";
import {outputSpec,outputFileName,DEFAULT_EXPORT_PREFERENCES} from "@/lib/output-spec";
import {analyzeScenes} from "@/lib/scene-analysis";
import {cutsFromLegacy,mergeSceneScan} from "@/lib/scene-tools";
import {processLocally,transcribeLocally} from "@/lib/local-processing";
import {createBackup,backupBlob,projectFileStem} from "@/lib/portable-project";
import {projectEditedAt,recentProjects as sortedProjects} from "@/lib/home-projects";

const empty=():EditDecisions=>({ranges:[],captions:[],sceneMarkers:[],scenesDetected:false,includeSceneDetection:false});
type Output={start:number;end:number;blob:Blob;url:string;revision:number;id:string;duration:number;vtt:string|null;name:string;metadata?:MediaMetadata;settings:NonNullable<SavedProject["exportSettings"]>};
type Work="checking"|"opening"|"cuts"|"captions"|"processing"|"backup"|null;
type SidebarTab="scenes"|"effects"|"captions"|"details";
type EffectState={brightness:number;contrast:number;saturate:number;warmth:number;blur:number};

const DEFAULT_FX:EffectState={brightness:100,contrast:100,saturate:100,warmth:0,blur:0};
const FX_PRESETS:{name:string;fx:EffectState}[]=[
 {name:"Clean",fx:DEFAULT_FX},
 {name:"Cinema",fx:{brightness:96,contrast:118,saturate:88,warmth:8,blur:0}},
 {name:"Moody",fx:{brightness:88,contrast:124,saturate:74,warmth:0,blur:0}},
 {name:"B&W",fx:{brightness:102,contrast:122,saturate:0,warmth:0,blur:0}},
 {name:"Warm",fx:{brightness:104,contrast:106,saturate:112,warmth:26,blur:0}},
 {name:"Crisp",fx:{brightness:102,contrast:116,saturate:118,warmth:0,blur:0}},
];
const ACCEPTED_TYPES=["video/mp4","video/quicktime","video/webm","video/x-matroska"];

export default function SimpleEditor(){
 const [file,setFile]=useState<File|null>(null),[sourceUrl,setSourceUrl]=useState<string|null>(null),[media,setMedia]=useState<MediaMetadata|null>(null);
 const [identity,setIdentity]=useState<{id:string;createdAt:number;original:boolean}|null>(null),[loaded,setLoaded]=useState<SavedProject|null>(null);
 const [history,setHistory]=useState(()=>createHistory(empty())),historyRef=useRef(history);
 const [result,setResult]=useState<Output|null>(null),[work,setWork]=useState<Work>(null),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [includeCaptions,setIncludeCaptions]=useState(false),[snap,setSnap]=useState(false),[currentTime,setCurrentTime]=useState(0),[isPlaying,setIsPlaying]=useState(false);
 const [projects,setProjects]=useState<SavedProjectSummary[]>([]),[historyState,setHistoryState]=useState<"loading"|"ready"|"failed">("loading"),[historyMessage,setHistoryMessage]=useState("");
 const [saveStatus,setSaveStatus]=useState(""),[saved,setSaved]=useState<{id:string;revision:number;output:Output|null;includeCaptions:boolean}|null>(null),[saveAttempt,setSaveAttempt]=useState(0);
 const [sidebarTab,setSidebarTab]=useState<SidebarTab>("scenes"),[dragging,setDragging]=useState(false);
 const [fx,setFx]=useState<EffectState>(DEFAULT_FX);
 const video=useRef<HTMLVideoElement>(null),fileInput=useRef<HTMLInputElement>(null),selection=useRef(false),seekRequest=useRef(0),mounted=useRef(true),generation=useRef(0),activeId=useRef<string|null>(null);
 const operation=useRef<AbortController|null>(null),saveQueue=useRef<Promise<void>>(Promise.resolve()),persistRef=useRef<()=>Promise<void>>(async()=>{});
 const busy=work!==null,blocked=Boolean(loaded&&usesExtendedTools(loaded)),edits=history.present,range=edits.ranges[0],start=range?.start??0,end=range?.end??0,duration=media?.duration??0;
 const cues=edits.captions,cuts=edits.sceneMarkers;
 const send=useCallback((action:EditAction)=>{const next=editReducer(historyRef.current,action);historyRef.current=next;setHistory(next);},[]);
 const change=useCallback((value:EditDecisions,action:string,group?:string)=>send({type:"edit",value,action,group}),[send]);
 const refresh=useCallback(async()=>{
  try{const values=await listSavedProjects();if(mounted.current){setProjects(sortedProjects(values));setHistoryState("ready");setHistoryMessage("");}}
  catch(error){if(mounted.current){setHistoryState("failed");setHistoryMessage(error instanceof Error?error.message:"Saved projects could not be loaded.");}}
 },[]);
 const snapshot=useCallback(():SavedProject|null=>{
  if(!file||!identity||!media||!range||blocked)return null;
  return {...loaded,id:identity.id,createdAt:identity.createdAt,updatedAt:Date.now(),title:loaded?.title??file.name,fileName:file.name,schemaVersion:2,
   sourceVideo:file,sourceIsExport:!identity.original,sourceDuration:media.duration,sourceBytes:file.size,rangeId:range.id,ranges:edits.ranges,trimStart:range.start,trimEnd:range.end,
   captions:edits.captions,captionsVtt:edits.captions.length?serializeCaptions(edits.captions):null,captionTimebase:"source",sceneMarkers:edits.sceneMarkers,markerTimebase:"source",sceneCuts:edits.sceneCuts,sceneAnalysis:edits.sceneAnalysis,sceneDetectionSucceeded:edits.scenesDetected,includeSceneDetection:edits.includeSceneDetection,includeCaptions,
   revision:history.revision,video:result?.blob,exportRevision:result?.revision,exportId:result?.id,outputBytes:result?.blob.size,exportSettings:result?.settings,exportMetadata:result?.metadata,
   exportCaptionsVtt:result?.vtt??null,exportTrimStart:result?.start,exportTrimEnd:result?.end,duration:result?.duration??range.end-range.start};
 },[file,identity,media,range,blocked,loaded,edits,includeCaptions,history.revision,result]);
 const persist=useCallback(async()=>{
  const project=snapshot();if(!project)return;
  if(mounted.current)setSaveStatus("Saving…");
  const pending=saveQueue.current.catch(()=>{}).then(()=>saveProject(project));saveQueue.current=pending;
  try{await pending;if(mounted.current&&activeId.current===project.id){setSaved({id:project.id,revision:project.revision??0,output:result,includeCaptions});setSaveStatus("Saved in this browser");await refresh();}}
  catch(error){if(mounted.current&&activeId.current===project.id)setSaveStatus("Save failed — keep this tab open");throw error;}
 },[snapshot,result,refresh,includeCaptions]);
 useEffect(()=>{persistRef.current=persist;},[persist]);
 useEffect(()=>{const timer=setTimeout(()=>void persist().catch(error=>{if(mounted.current)setHistoryMessage(error instanceof Error?error.message:"Local saving failed.");}),600);return()=>clearTimeout(timer);},[persist,saveAttempt]);
 const invalidate=useCallback(()=>{generation.current++;operation.current?.abort();},[]);
 useEffect(()=>{mounted.current=true;queueMicrotask(()=>{if(mounted.current)void refresh();});const flush=()=>{if(document.visibilityState==="hidden")void persistRef.current().catch(()=>{});};document.addEventListener("visibilitychange",flush);return()=>{mounted.current=false;invalidate();document.removeEventListener("visibilitychange",flush);void persistRef.current().catch(()=>{});};},[refresh,invalidate]);
 useEffect(()=>()=>{if(sourceUrl)URL.revokeObjectURL(sourceUrl);},[sourceUrl]);
 useEffect(()=>()=>{if(result)URL.revokeObjectURL(result.url);},[result]);
 const sourceCaptions=cues.length?"data:text/vtt;charset=utf-8,"+encodeURIComponent(serializeCaptions(cues)):undefined;
 const outputCues=mapCuesToOutput(cues,edits.ranges).filter(cue=>cue.text.trim()&&isSubtitleInterval(cue.start,cue.end));
 const valid=Boolean(media&&range&&!validateRange(start,end,duration,media.frameRate));
 const fxStyle=useMemo<CSSProperties>(()=>({
  filter:`brightness(${fx.brightness}%) contrast(${fx.contrast}%) saturate(${fx.saturate}%) sepia(${fx.warmth}%) blur(${fx.blur}px)`,
 }),[fx]);
 const fxDirty=fx.brightness!==100||fx.contrast!==100||fx.saturate!==100||fx.warmth!==0||fx.blur!==0;

 function begin(kind:Work){operation.current?.abort();const job={id:++generation.current,controller:new AbortController()};operation.current=job.controller;setWork(kind);setError("");return job;}
 function current(job:{id:number;controller:AbortController}){return mounted.current&&generation.current===job.id&&!job.controller.signal.aborted;}
 function finish(job:{id:number;controller:AbortController}){if(current(job)){setWork(null);operation.current=null;}}
 function cancel(){generation.current++;operation.current?.abort();operation.current=null;setWork(null);setMessage("Cancelled. Your source, caption edits and previous export are preserved.");}
 function seek(time:number){seekRequest.current++;selection.current=false;if(video.current)video.current.currentTime=Math.max(0,Math.min(duration,time));}
 function togglePlay(){
  const el=video.current;if(!el||!media)return;
  if(el.paused)void el.play().catch(()=>setError("Press play on the video to start playback."));
  else el.pause();
 }
 function setInAtPlayhead(){
  if(!range||!media||blocked)return;
  const t=video.current?.currentTime??currentTime;
  const clamped=Math.max(0,Math.min(end-0.05,t));
  if(!validateRange(clamped,end,duration,media.frameRate)){changeRange(clamped,end);setMessage("In point set to "+formatTime(clamped,2));}
 }
 function setOutAtPlayhead(){
  if(!range||!media||blocked)return;
  const t=video.current?.currentTime??currentTime;
  const clamped=Math.min(duration,Math.max(start+0.05,t));
  if(!validateRange(start,clamped,duration,media.frameRate)){changeRange(start,clamped);setMessage("Out point set to "+formatTime(clamped,2));}
 }
 function splitAtPlayhead(){
  if(!media||blocked)return;
  const t=video.current?.currentTime??currentTime;
  if(t<=0.05||t>=duration-0.05){setMessage("Move the playhead inside the clip to split.");return;}
  if(cuts.some(c=>Math.abs(c-t)<0.12)){setMessage("There's already a cut right here.");return;}
  const nextMarkers=[...cuts,t].sort((a,b)=>a-b);
  change({...historyRef.current.present,sceneMarkers:nextMarkers},"Split at playhead");
  setMessage("Cut added at "+formatTime(t,2)+".");
 }
 function pickFile(selected:File|undefined){
  if(!selected||busy)return;
  const ext=selected.name.split(".").pop()?.toLowerCase();
  if(!ACCEPTED_TYPES.includes(selected.type)&&!["mp4","mov","webm","mkv"].includes(ext??"")){setError("Choose an MP4, MOV, WebM, or MKV video.");return;}
  if(!selected.size){setError("This file is empty. Choose a video with footage.");return;}
  void openFile(selected);
 }
 async function openFile(selected:File,original=true){
  const job=begin("checking"),id=crypto.randomUUID();activeId.current=id;seekRequest.current++;selection.current=false;
  // eslint-disable-next-line react-hooks/purity
  setLoaded(null);setIdentity({id,createdAt:Date.now(),original});setFile(selected);setSourceUrl(URL.createObjectURL(selected));setMedia(null);setResult(null);setSaved(null);setCurrentTime(0);setIsPlaying(false);setIncludeCaptions(false);setSnap(false);setFx(DEFAULT_FX);setSidebarTab("scenes");send({type:"reset",value:empty()});setMessage("Checking the video…");setHistoryMessage("");
  try{const info=await probeMedia(selected,job.controller.signal);if(!current(job))return;setMedia(info);send({type:"reset",value:{...empty(),ranges:[{id:crypto.randomUUID(),sourceId:id,start:0,end:info.duration}]}});setMessage("");}
  catch(error){if(current(job))setError(error instanceof Error?error.message:"This video could not be read.");}
  finally{finish(job);}
 }
 async function openProject(summary:SavedProjectSummary){
  const job=begin("opening");setMessage("Opening saved project…");
  try{
   await saveQueue.current.catch(()=>{});const project=await loadSavedProject(summary.id);job.controller.signal.throwIfAborted();const blob=project.sourceVideo??project.video;if(!blob)throw Error("The saved media is missing. Choose its source video to start a new project.");
   const info=await probeMedia(blob,job.controller.signal);if(!current(job))return;const original=Boolean(project.sourceVideo)&&!project.sourceIsExport,decisions=simpleDecisions(project,info.duration,original),invalid=validateSequence(decisions.ranges,project.id,info.duration,info.frameRate);if(invalid)throw Error(invalid);
   const source=new File([blob],project.fileName,{type:blob.type});activeId.current=project.id;seekRequest.current++;selection.current=false;setLoaded(project);setFile(source);setSourceUrl(URL.createObjectURL(source));setMedia(info);setIdentity({id:project.id,createdAt:project.createdAt,original});setSaved(null);setCurrentTime(0);setIsPlaying(false);setSnap(false);setIncludeCaptions(Boolean(project.includeCaptions));send({type:"reset",value:decisions,revision:project.revision??0});
   const settings=project.exportSettings??{width:info.width,height:info.height,audio:info.hasAudio,timing:"source" as const,captions:"sidecar" as const,processor:"automatic" as const};
   setResult(project.video?{start:project.exportTrimStart??decisions.ranges[0].start,end:project.exportTrimEnd??decisions.ranges[0].end,blob:project.video,url:URL.createObjectURL(project.video),revision:project.exportRevision??0,id:project.exportId??project.id+"-legacy",duration:project.duration,vtt:project.exportCaptionsVtt??null,name:settings.fileName??outputFileName(project.fileName.replace(/\.[^.]+$/,""),DEFAULT_EXPORT_PREFERENCES),metadata:project.exportMetadata,settings}:null);
   setSaveStatus("Saved in this browser");setMessage(original?"":"This older project uses its saved export as the source. The original footage was not retained.");
  }catch(error){if(current(job)){setError(error instanceof Error?error.message:"Project could not be opened.");setMessage("");}}
  finally{finish(job);}
 }
 async function newVideo(){try{await persist();}catch(error){setError(error instanceof Error?error.message:"Save failed. Download your source and export before leaving.");return;}cancel();activeId.current=null;setFile(null);setSourceUrl(null);setMedia(null);setIdentity(null);setLoaded(null);setResult(null);setSaved(null);setFx(DEFAULT_FX);setIsPlaying(false);setMessage("");setError("");setHistoryMessage("");send({type:"reset",value:empty()});void refresh();}
 async function scan(job:{id:number;controller:AbortController},decisions:EditDecisions,replace=false){
  if(!file||!media||!identity)throw Error("Choose a video first.");
  const found=await analyzeScenes(file,identity.id,media.duration,0,media.duration,{mode:"quick",sensitivity:"balanced",scope:"source"},text=>{if(current(job))setMessage(text);},job.controller.signal);if(!current(job))throw new DOMException("Cancelled","AbortError");
  const merged=mergeSceneScan(decisions.sceneCuts??cutsFromLegacy(decisions.sceneMarkers),found.cuts,0,found.analysis.coverageEnd,replace,decisions.dismissedCuts);
  const next={...decisions,sceneMarkers:merged.map(cut=>cut.time),sceneCuts:merged,sceneAnalysis:found.analysis,scenesDetected:found.analysis.complete,includeSceneDetection:true};
  change(next,"Detect cuts");setMessage(found.cuts.length+" likely cuts found."+(found.analysis.complete?"":" Partial scan; only part of the video was checked."));return next;
 }
 async function detect(){if(!file||!media||blocked)return;if(cuts.length&&!window.confirm("Rescan and replace the existing cut markers? Undo can restore them."))return;const job=begin("cuts");try{await scan(job,historyRef.current.present,true);}catch(error){if(current(job))setError(error instanceof Error?error.message:"Cut detection failed.");}finally{finish(job);}}
 async function recognize(job:{id:number;controller:AbortController},decisions:EditDecisions){
  if(!file||!media)throw Error("Choose a video first.");if(!media.hasAudio)throw Error("This video has no audio track.");
  const range=decisions.ranges[0],vtt=await transcribeLocally(file,range.start,range.end,text=>{if(current(job))setMessage(text);},job.controller.signal);if(!current(job))throw new DOMException("Cancelled","AbortError");
  const captions=parseCaptions(vtt).map(cue=>({...cue,start:cue.start+range.start,end:cue.end+range.start}));const next={...decisions,captions};change(next,"Generate captions");return next;
 }
 async function regenerate(){if(blocked||!file||!media)return;if(cues.length&&!window.confirm("Replace your current captions with a new transcription? Undo can restore your wording."))return;const job=begin("captions");try{const next=await recognize(job,historyRef.current.present);setMessage(next.captions.length+" captions ready to review.");}catch(error){if(current(job))setError((error instanceof Error?error.message:"Transcription failed.")+" Existing captions are preserved.");}finally{finish(job);}}
 async function processVideo(){
  if(!file||!media||!identity||blocked||!valid)return;
  if(media.hdr&&(start!==0||end!==media.duration)){setError("HDR trimming is unavailable until color-preserving rendering is verified. The original source is still available to download.");return;}
  const job=begin("processing"),warnings:string[]=[];let decisions=historyRef.current.present;
  try{
   if(decisions.includeSceneDetection&&!decisions.scenesDetected){try{decisions=await scan(job,decisions);}catch(error){job.controller.signal.throwIfAborted();warnings.push("Cut detection: "+(error instanceof Error?error.message:"unavailable"));}}
   if(includeCaptions&&!decisions.captions.length){try{decisions=await recognize(job,decisions);}catch(error){job.controller.signal.throwIfAborted();warnings.push("Captions: "+(error instanceof Error?error.message:"unavailable"));}}
   if(!current(job))return;const selected=decisions.ranges[0],revision=historyRef.current.revision,spec=outputSpec(media.width,media.height,media.hasAudio);
   const processed=await processLocally(file,selected.start,selected.end,(_phase,_status,text)=>{if(current(job))setMessage(text);},{sourceDuration:media.duration,sceneDetection:false,captions:false,ranges:[selected],outputSpec:spec,signal:job.controller.signal});
   if(!current(job))return;setMessage("Checking the exported video…");const measured=await validateOutput(processed.video,{...media,width:spec.width,height:spec.height,hasAudio:spec.audio},selected.end-selected.start,job.controller.signal);if(!current(job))return;
   const delivered=mapCuesToOutput(decisions.captions,[selected]).filter(cue=>cue.text.trim()&&isSubtitleInterval(cue.start,cue.end)),name=outputFileName(file.name.replace(/\.[^.]+$/,""),loaded?.exportPreferences??DEFAULT_EXPORT_PREFERENCES);
   setResult({start:selected.start,end:selected.end,blob:processed.video,url:URL.createObjectURL(processed.video),revision,id:crypto.randomUUID(),duration:measured.duration,vtt:delivered.length?serializeCaptions(delivered):null,name,metadata:measured,settings:{width:measured.width,height:measured.height,audio:measured.hasAudio,timing:"source",captions:"sidecar",processor:"automatic",fileName:name}});
   setMessage("Export ready."+(warnings.length?" "+warnings.join(" · "):""));
  }catch(error){if(current(job))setError((error instanceof Error?error.message:"Processing failed.")+" Your previous export is preserved.");}
  finally{finish(job);}
 }
 async function backup(){
  if(!file||!media||!loaded)return;const job=begin("backup");
  try{const manifest=await createBackup(loaded,historyRef.current.present,media,file,job.controller.signal,progress=>{if(current(job))setMessage("Preparing backup… "+Math.round(progress*100)+"%");});if(!current(job))return;const blob=backupBlob(manifest,file,loaded.mediaAssets),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=projectFileStem(loaded.title??loaded.fileName)+".cutmark";a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);setMessage("Full project backup download started.");}
  catch(error){if(current(job))setError(error instanceof Error?error.message:"The backup could not be made. The saved project is unchanged.");}finally{finish(job);}
 }
 function changeRange(start:number,end:number){if(!range||blocked)return;change({...historyRef.current.present,ranges:[{...range,start,end}]},"Change trim");}
 function patchCue(id:number,patch:Partial<CaptionCue>,typing=false){change({...historyRef.current.present,captions:historyRef.current.present.captions.map(cue=>cue.id===id?{...cue,...patch}:cue)},typing?"Edit caption text":"Adjust caption",typing?"caption-"+id:undefined);}
 function addCue(){const playhead=video.current?.currentTime??0,start=Math.max(0,Math.min(duration-.001,playhead)),id=Math.max(0,...cues.map(cue=>cue.id))+1;change({...historyRef.current.present,captions:[...cues,{id,start,end:Math.min(duration,start+2),text:"New caption"}]},"Add caption");}
 function jumpCut(direction:-1|1){const t=video.current?.currentTime??0,sorted=[...cuts].sort((a,b)=>a-b),point=direction===1?sorted.find(cut=>cut>t+.000001):sorted.reverse().find(cut=>cut<t-.000001);if(point!==undefined)seek(point);}
 function removeCut(time:number){change({...historyRef.current.present,sceneMarkers:cuts.filter(c=>c!==time)},"Remove cut");}
 async function inspectEnd(){if(!file)return;const ticket=++seekRequest.current,sourceGeneration=generation.current;const point=await lastIncludedFrame(file,end).catch(()=>null);if(ticket===seekRequest.current&&sourceGeneration===generation.current)seek(Math.max(start,point??end-1/(media?.frameRate??30)));}
 const displayedSave=blocked?"Saved project kept unchanged":saveStatus.startsWith("Save failed")||saveStatus==="Saving…"?saveStatus:saved&&saved.id===identity?.id&&saved.revision===history.revision&&saved.output===result&&saved.includeCaptions===includeCaptions?"Saved":file&&media?"Unsaved changes":saveStatus;
 const sortedCuts=[...cuts].sort((a,b)=>a-b);

 return (
  <section
   className="nle-frame"
   aria-label="Video editor"
   tabIndex={0}
   onKeyDown={event=>{
    if(event.target instanceof HTMLElement&&event.target.closest("input,textarea,select,video,button,a,summary"))return;
    if(busy||blocked)return;
    const key=event.key.toLowerCase();
    if((event.ctrlKey||event.metaKey)&&key==="z"){event.preventDefault();send({type:event.shiftKey?"redo":"undo"});return;}
    if(!media)return;
    if(event.code==="Space"){event.preventDefault();togglePlay();}
    else if(key==="k"){event.preventDefault();video.current?.pause();}
    else if(key==="j"){event.preventDefault();seek((video.current?.currentTime??currentTime)-5);}
    else if(key==="l"){event.preventDefault();seek((video.current?.currentTime??currentTime)+5);}
    else if(key==="i"){event.preventDefault();setInAtPlayhead();}
    else if(key==="o"){event.preventDefault();setOutAtPlayhead();}
    else if(key==="c"){event.preventDefault();splitAtPlayhead();}
   }}
  >
   <header className="nle-topbar">
    <div className="nle-topbar-left">
     <div className="nle-title-group">
      <h2>{file?loaded?.title??file.name:"Untitled project"}</h2>
      <span className="nle-save-pill" role="status">{file?displayedSave:"No clip loaded"}</span>
     </div>
    </div>

    <div className="nle-timecode">{formatTime(currentTime)}</div>

    <div className="nle-topbar-right">
     {file?<button type="button" className="nle-ghost-btn" disabled={busy} onClick={()=>void newVideo()}>New</button>:<button type="button" className="nle-ghost-btn" disabled={busy} onClick={()=>fileInput.current?.click()}>Import</button>}
     <button type="button" className="nle-export-btn" disabled={busy||blocked||!valid} onClick={()=>void processVideo()}>{work==="processing"?"Exporting…":"Export"}</button>
    </div>
   </header>

   <div className="nle-workspace">
    <div className="nle-upper">
     <nav className="nle-rail" aria-label="Editor tools">
      <button type="button" className={sidebarTab==="scenes"?"nle-rail-btn active":"nle-rail-btn"} aria-label="Scenes & Cuts" title="Scenes & Cuts" onClick={()=>setSidebarTab("scenes")}>
       <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><line x1="9" y1="5" x2="9" y2="19"/></svg>
      </button>
      <button type="button" className={sidebarTab==="effects"?"nle-rail-btn active":"nle-rail-btn"} aria-label="Effects & Color" title="Effects & Color" onClick={()=>setSidebarTab("effects")}>
       <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="11" cy="18" r="2"/></svg>
      </button>
      <button type="button" className={sidebarTab==="captions"?"nle-rail-btn active":"nle-rail-btn"} aria-label="Captions" title="Captions" onClick={()=>{setSidebarTab("captions");if(file)setIncludeCaptions(true);}}>
       <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>
      </button>
      <button type="button" className={sidebarTab==="details"?"nle-rail-btn active":"nle-rail-btn"} aria-label="Details" title="Clip details & settings" onClick={()=>setSidebarTab("details")}>
       <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </button>
     </nav>

     <aside className="nle-sidebar" aria-label="Workspace inspector">
      {sidebarTab==="scenes"&&(
       <div className="nle-sidebar-pane">
        <div className="nle-sidebar-head">
         <span>{file?"SCENES & CUTS":"RECENT"}</span>
         {file&&<button type="button" className="nle-mini-btn" disabled={busy||blocked||!media} onClick={()=>void detect()}>{edits.scenesDetected?"Rescan":"Auto-detect"}</button>}
        </div>
        <div className="nle-scene-list">
         {!file?(
          historyState==="loading"?<p className="nle-empty-note">Loading saved projects…</p>:
          !projects.length?<p className="nle-empty-note">Drop a video in the preview stage to start. Saved drafts show up here.</p>:
          projects.map(project=>(
           <div key={project.id} className="nle-recent-row">
            <button type="button" className="nle-recent-open" disabled={busy} onClick={()=>void openProject(project)}>
             <span className="nle-scene-name">{project.title??project.fileName}</span>
             <span className="nle-scene-time">{projectEditedAt(project)?new Date(projectEditedAt(project)).toLocaleDateString():"Draft"}</span>
            </button>
            <button type="button" className="nle-cue-del" aria-label={"Delete "+(project.title??project.fileName)} disabled={busy} onClick={async()=>{if(!window.confirm("Delete this project from this browser?"))return;try{await deleteSavedProject(project.id);await refresh();}catch(err){setHistoryMessage(err instanceof Error?err.message:"Deletion failed.");setHistoryState("failed");}}}>×</button>
           </div>
          ))
         ):!sortedCuts.length?(
          <p className="nle-empty-note">Press Split (C) anywhere on the timeline to add a cut, or click Auto-detect.</p>
         ):sortedCuts.map((t,idx)=>(
          <div key={idx} className="nle-scene-row-wrap">
           <button type="button" className="nle-scene-row" onClick={()=>seek(t)}>
            <span className="nle-scene-bar" aria-hidden="true"/>
            <span className="nle-scene-name">SCENE_{String(idx+1).padStart(2,"0")}</span>
            <span className="nle-scene-time">{formatTime(t,2)}</span>
           </button>
           <button type="button" className="nle-cue-del" aria-label={"Remove cut at "+formatTime(t,2)} onClick={()=>removeCut(t)}>×</button>
          </div>
         ))}
        </div>
        {file&&(
         <div className="nle-sidebar-footer">
          <div className="nle-cut-nav">
           <button type="button" className="nle-mini-btn" disabled={busy||!cuts.length} onClick={()=>jumpCut(-1)}>← Prev</button>
           <button type="button" className="nle-mini-btn" disabled={busy||!cuts.length} onClick={()=>jumpCut(1)}>Next →</button>
          </div>
          <label className="nle-snap-toggle">
           <input type="checkbox" checked={snap} disabled={busy||!cuts.length} onChange={event=>setSnap(event.target.checked)}/>
           <span>Snap trim to cuts</span>
          </label>
         </div>
        )}
       </div>
      )}

      {sidebarTab==="effects"&&(
       <div className="nle-sidebar-pane">
        <div className="nle-sidebar-head">
         <span>EFFECTS &amp; COLOR</span>
         {fxDirty&&<button type="button" className="nle-mini-btn" onClick={()=>setFx(DEFAULT_FX)}>Reset</button>}
        </div>
        <div className="nle-preset-grid">
         {FX_PRESETS.map(p=>(
          <button key={p.name} type="button" className="nle-mini-btn" onClick={()=>setFx(p.fx)}>{p.name}</button>
         ))}
        </div>
        <div className="nle-fx-sliders">
         <label><span>Brightness <b>{fx.brightness}%</b></span><input type="range" min={50} max={150} value={fx.brightness} onChange={e=>setFx(v=>({...v,brightness:+e.target.value}))}/></label>
         <label><span>Contrast <b>{fx.contrast}%</b></span><input type="range" min={50} max={150} value={fx.contrast} onChange={e=>setFx(v=>({...v,contrast:+e.target.value}))}/></label>
         <label><span>Saturation <b>{fx.saturate}%</b></span><input type="range" min={0} max={200} value={fx.saturate} onChange={e=>setFx(v=>({...v,saturate:+e.target.value}))}/></label>
         <label><span>Warmth <b>{fx.warmth}%</b></span><input type="range" min={0} max={60} value={fx.warmth} onChange={e=>setFx(v=>({...v,warmth:+e.target.value}))}/></label>
         <label><span>Blur <b>{fx.blur}px</b></span><input type="range" min={0} max={8} step={0.5} value={fx.blur} onChange={e=>setFx(v=>({...v,blur:+e.target.value}))}/></label>
        </div>
        <p className="nle-empty-note" style={{marginTop:"auto"}}>Live preview grading — applies right in the player while you edit.</p>
       </div>
      )}

      {sidebarTab==="captions"&&(
       <div className="nle-sidebar-pane">
        <div className="nle-sidebar-head">
         <span>CAPTIONS</span>
         <button type="button" className="nle-mini-btn" disabled={busy||!media} onClick={addCue}>+ Add</button>
        </div>
        <div className="nle-caption-scroll">
         {!file?<p className="nle-empty-note">Import a video to generate or edit local English captions.</p>:
         !cues.length?<p className="nle-empty-note">Transcribe locally below or add a caption at the playhead.</p>:
         cues.map(cue=>(
          <article key={cue.id} className="nle-cue-card" aria-label={"Caption "+cue.id}>
           <div className="nle-cue-top">
            <button type="button" className="nle-scene-time" onClick={()=>seek(cue.start)}>{formatTime(cue.start,2)}</button>
            <button type="button" className="nle-cue-del" aria-label={"Remove caption "+cue.id} disabled={busy} onClick={()=>change({...historyRef.current.present,captions:cues.filter(item=>item.id!==cue.id)},"Remove caption")}>×</button>
           </div>
           <textarea aria-label={"Caption "+cue.id+" text"} value={cue.text} disabled={busy} onChange={event=>patchCue(cue.id,{text:event.target.value},true)} rows={2}/>
           <div className="nle-cue-times">
            <label>In<TimeField value={cue.start} label={"Caption "+cue.id+" start time"} disabled={busy} validate={value=>validateRange(value,cue.end,duration)??(isSubtitleInterval(value,cue.end)?null:"Keep 1ms gap")} onCommit={value=>patchCue(cue.id,{start:value})}/></label>
            <label>Out<TimeField value={cue.end} label={"Caption "+cue.id+" end time"} disabled={busy} validate={value=>validateRange(cue.start,value,duration)??(isSubtitleInterval(cue.start,value)?null:"Keep 1ms gap")} onCommit={value=>patchCue(cue.id,{end:value})}/></label>
           </div>
          </article>
         ))}
        </div>
        <div className="nle-sidebar-footer">
         <button type="button" className="nle-mini-btn" disabled={busy||!media?.hasAudio} onClick={()=>void regenerate()}>Transcribe locally</button>
         {file&&!blocked&&outputCues.length>0&&<a className="nle-mini-btn" href={"data:application/x-subrip;charset=utf-8,"+encodeURIComponent(serializeSubRip(outputCues))} download={projectFileStem(file.name.replace(/\.[^.]+$/,""))+"-captions.srt"}>Download .srt</a>}
        </div>
       </div>
      )}

      {sidebarTab==="details"&&(
       <div className="nle-sidebar-pane">
        <div className="nle-sidebar-head"><span>CLIP &amp; SHORTCUTS</span></div>
        <dl className="nle-meta-list">
         <div><dt>File</dt><dd>{file?file.name:"—"}</dd></div>
         <div><dt>Duration</dt><dd>{duration?formatTime(duration):"—"}</dd></div>
         <div><dt>Selected</dt><dd>{valid?formatTime(end-start):"—"}</dd></div>
         <div><dt>Cuts</dt><dd>{cuts.length||"—"}</dd></div>
         <div><dt>Captions</dt><dd>{cues.length||"None"}</dd></div>
        </dl>
        <div className="nle-shortcuts">
         <span><b>Space</b> Play / Pause</span>
         <span><b>I / O</b> Set In / Out</span>
         <span><b>C</b> Split at playhead</span>
         <span><b>J / L</b> Jump ±5s</span>
        </div>
        <div className="nle-options-stack">
         <label><input type="checkbox" checked={edits.includeSceneDetection} disabled={busy||blocked||!media} onChange={event=>change({...historyRef.current.present,includeSceneDetection:event.target.checked},"Change scene detection")}/><span>Auto-detect scene cuts</span></label>
         <label><input type="checkbox" checked={includeCaptions} disabled={busy||blocked||!media?.hasAudio} onChange={event=>setIncludeCaptions(event.target.checked)}/><span>Generate captions on export</span></label>
        </div>
        {file&&(
         <div className="nle-sidebar-footer">
          <a className="nle-mini-btn" href={sourceUrl??undefined} download={file.name}>Download source</a>
          {blocked&&<button type="button" className="nle-mini-btn" disabled={busy} onClick={()=>void backup()}>Full backup</button>}
         </div>
        )}
       </div>
      )}
     </aside>

     <div className="nle-stage">
      {blocked&&file&&<section className="basic-preserved" role="status"><h3>This project is kept unchanged.</h3><p>It uses tools outside the simple editor. Start a copy or download a backup.</p><div><button type="button" className="nle-ghost-btn" disabled={busy} onClick={()=>void openFile(file,identity?.original??true)}>Start copy</button><button type="button" className="nle-ghost-btn" disabled={busy} onClick={()=>void backup()}>Backup</button></div></section>}

      <div
       className={"nle-viewport"+(dragging?" is-dragging":"")}
       onDragOver={event=>{if(!file){event.preventDefault();setDragging(true);}}}
       onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDragging(false);}}
       onDrop={event=>{if(!file){event.preventDefault();setDragging(false);pickFile(event.dataTransfer.files[0]);}}}
      >
       {!file?(
        <div className="nle-drop-empty">
         <p className="nle-drop-title">Drop a video to edit</p>
         <p className="nle-drop-sub">MP4, MOV, WebM, or MKV · Trim, split, grade &amp; caption locally</p>
         <button type="button" className="nle-export-btn" disabled={busy} onClick={()=>fileInput.current?.click()}>Choose video</button>
        </div>
       ):(
        <video
         key={sourceUrl}
         ref={video}
         aria-label="Video preview"
         src={sourceUrl??undefined}
         controls
         playsInline
         preload="metadata"
         className="nle-video"
         style={fxStyle}
         onPlay={()=>setIsPlaying(true)}
         onPause={()=>{setIsPlaying(false);selection.current=false;}}
         onTimeUpdate={event=>{const element=event.currentTarget;setCurrentTime(element.currentTime);if(selection.current&&element.currentTime>=end){element.pause();selection.current=false;}}}
         onError={()=>{setError("This browser cannot preview the source codec. Your original source remains available.");}}
        >
         {sourceCaptions&&<track key={sourceCaptions} src={sourceCaptions} kind="captions" srcLang="und" label="Edited captions" default/>}
        </video>
       )}
       <input ref={fileInput} aria-label="Source video file" type="file" tabIndex={-1} className="sr-only" disabled={busy} accept={ACCEPTED_TYPES.join(",")+",.mp4,.mov,.webm,.mkv"} onChange={event=>{pickFile(event.target.files?.[0]);event.currentTarget.value="";}}/>
      </div>

      {/* Premiere-style Cutting & Transport Toolbar */}
      <div className="nle-transport">
       <div className="nle-transport-left">
        <button type="button" className="nle-mini-btn" disabled={busy||!media} onClick={togglePlay}>{isPlaying?"Pause":"Play"}</button>
        <button type="button" className="nle-mini-btn" disabled={busy||!media||blocked} onClick={setInAtPlayhead} title="Set In point (I)">Set In</button>
        <button type="button" className="nle-mini-btn" disabled={busy||!media||blocked} onClick={setOutAtPlayhead} title="Set Out point (O)">Set Out</button>
        <button type="button" className="nle-mini-btn" disabled={busy||!media||blocked} onClick={splitAtPlayhead} title="Add cut at playhead (C)">Split</button>
        <button type="button" className="nle-mini-btn" disabled={busy||!valid} onClick={()=>{if(video.current){video.current.currentTime=start;selection.current=true;void video.current.play().catch(()=>setError("Press play on the video to preview the selection."));}}}>Preview cut</button>
       </div>
       <div className="nle-transport-right">
        {(history.past.length>0||history.future.length>0)&&<>
         <button type="button" className="nle-mini-btn" disabled={busy||!history.past.length||blocked} onClick={()=>send({type:"undo"})}>Undo</button>
         <button type="button" className="nle-mini-btn" disabled={busy||!history.future.length||blocked} onClick={()=>send({type:"redo"})}>Redo</button>
        </>}
        <button type="button" className="nle-mini-btn" disabled={busy||!media} onClick={()=>void inspectEnd()} title="Jump to end of selection">End</button>
        {result&&<a className="nle-export-link" href={result.url} download={result.name}>Download MP4 ↗</a>}
        {busy&&<button type="button" className="nle-mini-btn" onClick={cancel}>Cancel</button>}
       </div>
      </div>

      {(message||error||historyMessage)&&<p className={"nle-status"+(error?" is-error":"")} role={error?"alert":"status"}>{error||message||historyMessage}</p>}
      {saveStatus.startsWith("Save failed")&&<div className="nle-status is-error" role="alert"><span>{historyMessage||"Browser storage failed."}</span><button type="button" className="nle-mini-btn" onClick={()=>setSaveAttempt(v=>v+1)}>Retry</button></div>}
     </div>
    </div>

    <SimpleTimeline key={identity?.id??"empty"} duration={duration||180} start={file?start:0} end={file?end:0} currentTime={currentTime} videoRef={video} frameRate={media?.frameRate??null} cuts={cuts} snap={snap} disabled={busy||blocked||!media} cues={cues} onChange={changeRange} onSeek={seek}/>
   </div>
  </section>
 );
}
