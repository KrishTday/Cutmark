import type {SavedProject} from "./project-history";
import type {EditDecisions} from "./editable-project";
import {parseCaptions} from "./captions";
import {DEFAULT_FRAMING,DEFAULT_AUDIO} from "./adjustments";

export function usesExtendedTools(project:SavedProject):boolean {
 if((project.ranges?.length??0)>1||project.images?.length||project.titles?.length||project.clips?.length||project.assembly?.sources.length)return true;
 if(project.captionDelivery&&project.captionDelivery!=="sidecar")return true;
 if(project.framing&&Object.entries(DEFAULT_FRAMING).some(([key,value])=>project.framing![key as keyof typeof DEFAULT_FRAMING]!==value))return true;
 if(project.audioAdjustments&&Object.entries(DEFAULT_AUDIO).some(([key,value])=>project.audioAdjustments![key as keyof typeof DEFAULT_AUDIO]!==value))return true;
 const settings=project.exportPreferences;
 return Boolean(settings&&(settings.resolution!=="source"||settings.quality!=="balanced"||settings.audio!=="keep"));
}
export function simpleDecisions(project:SavedProject,duration:number,original:boolean):EditDecisions {
 const sourceTime=original||project.captionTimebase==="source";
 const start=sourceTime?project.trimStart??0:0,end=sourceTime?project.trimEnd??duration:duration;
 const captionOffset=project.captionTimebase!=="source"&&original?project.exportTrimStart??project.trimStart??0:0;
 const markerOffset=project.markerTimebase!=="source"&&original?project.exportTrimStart??project.trimStart??0:0;
 return {
  projectTitle:project.title,ranges:project.ranges?.map(range=>({...range,sourceId:project.id}))??[{id:project.rangeId??project.id+"-range",sourceId:project.id,start,end}],
  captions:project.captions??parseCaptions(project.captionsVtt??"").map(cue=>({...cue,start:cue.start+captionOffset,end:cue.end+captionOffset})),
  sceneMarkers:(project.sceneMarkers??[]).map(time=>time+markerOffset),scenesDetected:project.sceneDetectionSucceeded??Boolean(project.sceneMarkers?.length),includeSceneDetection:project.includeSceneDetection??false,
  images:project.images,titles:project.titles,assembly:project.assembly,clips:project.clips,framing:project.framing,audioAdjustments:project.audioAdjustments,captionStyle:project.captionStyle,captionDelivery:project.captionDelivery,captionGuidance:project.captionGuidance,exportPreferences:project.exportPreferences,
  sceneCuts:project.sceneCuts,sceneAnalysis:project.sceneAnalysis,sceneSettings:project.sceneSettings,dismissedCuts:project.dismissedCuts,editorialMarkers:project.editorialMarkers,
 };
}
