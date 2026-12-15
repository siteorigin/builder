/**
 * The page's side of the gap, max width and column handles (#385), with the real preview bridge in a real browser
 * frame: the selected box's layout comes with its outline report (a grid's columns, a stack's items, how wide it may
 * be), page-width styles are measured against the width a percentage is taken of, a drag's preview takes only the
 * values a drag can write, and a column preview stays until the page's own stylesheet shows every column as it did.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gutters, hitHalves, marginsOffWords } from '../../src/renderer/src/lib/layout-drag';
import { marginGripAt, paddingGripAt } from '../../src/renderer/src/lib/spacing-drag';
import { layoutOf, spacingOf } from '../../src/renderer/src/lib/payload';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
:root{--so-container-half:50%;--so-space-lg:24px}
body{margin:0;font:16px/20px sans-serif}
#wrap{width:1000px;padding:0 20px}
#grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,2fr);column-gap:24px;row-gap:16px;max-width:800px;margin-inline:auto}
#grid p{margin:0;height:40px}
#row{display:flex;column-gap:20px;margin:0 24px}
#row span{display:block;width:100px;height:40px}
#pct{display:grid;grid-template-columns:[a] minmax(0,1fr) [b] minmax(0,1fr) [c];grid-template-rows:80px 80px;height:216px;column-gap:10%;row-gap:10%;justify-content:safe start;max-width:50%;margin-left:auto;margin-right:24px}
#fit{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));column-gap:20px;width:680px}
#cards{display:grid;grid-template-columns:400px 600px}
#item{max-width:200px;margin-inline:auto}
#flat{display:flex;column-gap:8px}
#flat span{display:block;width:50px;height:20px}
#tall{display:flex;flex-direction:column;row-gap:10%}
#tall i{display:block;height:100px}
#half{display:flex;flex-direction:column;row-gap:10%;height:50%}
#hole{display:grid;grid-template-columns:100px 0px 100px 100px;column-gap:20px}
#span{display:grid;grid-template-columns:100px 100px;grid-auto-rows:40px;gap:10px}
#span i{display:block}
#six{display:grid;grid-template-columns:repeat(6,100px);column-gap:20px;row-gap:10px;grid-auto-rows:50px;width:720px}
#six > i,#rtl3 > i{display:block}
#rtl3{display:grid;direction:rtl;grid-template-columns:repeat(3,100px);column-gap:20px;grid-auto-rows:40px;width:340px}
#narrow,#scroll,#fullw{display:grid;grid-template-columns:repeat(6,100px);grid-auto-rows:30px}
#narrow > i,#scroll > i,#zero > i{display:block}
#scroll{width:300px;overflow-x:auto}
#zero{display:grid;grid-template-columns:100px 100px}
#fitrows{display:grid;grid-template-columns:100px 100px;grid-template-rows:repeat(auto-fit,100px);row-gap:20px;height:350px}
#over{display:grid;grid-template-columns:100px 100px 100px;grid-auto-rows:30px}
#over > i,#fitrows > i{display:block}
#pic{width:300px;background:#ccc}
#sized{width:1000px}
/* A page rule that would size anything put straight into the document: the bridge's measuring box keeps its own size. */
html > :not(head):not(body){max-width:300px;padding:7px}
@container (max-width: 290px){.cqchild,.cqchild::before{opacity:.5}}
.cqchild::before{content:'';display:block;height:4px;transition:opacity 2s}
@keyframes spin{to{transform:rotate(360deg)}}
@container (max-width: 245px){.sibkid{opacity:.5}}
.sibkid.sibkid.sibkid{transition:opacity 2s!important}
</style><style id="site"></style></head><body><div id="wrap">
<div id="grid" data-so-ctx="page:p" data-so-node="grid"><p>a</p><p>b</p><p>c</p></div>
<div id="row" data-so-ctx="page:p" data-so-node="row"><span>1</span><span>2</span><span style="position:absolute">x</span><span>3</span></div>
<div id="pct" data-so-ctx="page:p" data-so-node="pct"><i>a</i><i>b</i></div>
<div id="fit" data-so-ctx="page:p" data-so-node="fit"><i>a</i><i>b</i></div>
<div id="span" data-so-ctx="page:p" data-so-node="span"><div style="display:contents"><i style="grid-column:span 2">a</i></div><i style="position:absolute">x</i><i>b</i><i>c</i></div>
<div id="six"><i>a</i><div style="display:contents"><i data-so-ctx="page:p" data-so-node="wide" style="grid-column-end:span 4">w</i></div><i data-so-ctx="page:p" data-so-node="pinned" style="grid-column-start:3;grid-row:span 2/span 2">p</i></div>
<div id="areas" style="display:grid;grid-template-columns:100px 100px 100px;grid-auto-rows:50px;grid-template-areas:'lead lead aside' 'body quote aside'"><i style="grid-area:lead">l</i><i data-so-ctx="page:p" data-so-node="inarea" style="display:block;grid-area:aside">a</i><i data-so-ctx="page:p" data-so-node="overarea" style="display:block;grid-area:body;height:130px">o</i><i data-so-ctx="page:p" data-so-node="movedarea" style="display:block;grid-area:aside;grid-column-start:2">m</i><i data-so-ctx="page:p" data-so-node="pastarea" style="display:block;grid-area:lead;grid-column-start:3">p</i><i data-so-ctx="page:p" data-so-node="backarea" style="display:block;grid-area:quote;grid-column-end:1">b</i></div>
<div id="rtl3"><i>a</i><i data-so-ctx="page:p" data-so-node="rtlitem" style="grid-column-end:span 2">r</i></div>
<div id="narrow"><i data-so-ctx="page:p" data-so-node="narrow" style="grid-column-end:span 3;justify-self:end;width:40px">n</i></div>
<div id="scroll"><i style="grid-column-end:span 2">a</i><i data-so-ctx="page:p" data-so-node="scrolled" style="grid-column-end:span 2">b</i><i style="grid-column-end:span 2">c</i></div>
<div id="fullw"><i data-so-ctx="page:p" data-so-node="fullw" style="grid-column:1 / -1;justify-self:end;width:40px">w</i></div>
<div id="over"><i data-so-ctx="page:p" data-so-node="over" style="grid-column-start:2;min-width:150px">o</i><i data-so-ctx="page:p" data-so-node="implicitfull" style="grid-column:1 / -1">f</i><i style="grid-column-start:4">x</i></div>
<div id="tallzero" style="display:grid;grid-template-columns:100px;grid-template-rows:100px 100px 0px;row-gap:20px"><i data-so-ctx="page:p" data-so-node="tallzero" style="display:block;grid-row:span 3/span 3;align-self:start;height:30px">t</i></div>
<div id="fitend" style="display:grid;grid-template-columns:100px;grid-template-rows:repeat(auto-fit,100px);row-gap:20px;height:350px"><i data-so-ctx="page:p" data-so-node="fitend" style="display:block;grid-row:span 2/span 2;align-self:end;height:30px">e</i></div>
<div id="fullstart" style="display:grid;grid-template-columns:repeat(3,100px)"><i data-so-ctx="page:p" data-so-node="fullstart" style="display:block;grid-column:1 / -1;justify-self:start;width:100px">s</i></div>
<div id="lastzero" style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:100px 80px 0px"><i style="display:block">a</i><i style="display:block">b</i><i data-so-ctx="page:p" data-so-node="lastzero" style="display:block;grid-row:span 2 / span 2">z</i></div>
<div id="fitrows"><i data-so-ctx="page:p" data-so-node="fitrows" style="display:block">f</i></div>
<div id="zero"><i style="height:80px">tall</i><i data-so-ctx="page:p" data-so-node="short" style="grid-row:span 2/span 2">short</i></div>
<div id="cards"><div id="item" data-so-ctx="page:p" data-so-node="item">x</div></div>
<div id="flat" data-so-ctx="page:p" data-so-node="flat"><span>1</span><div style="display:contents"><span>2</span><span style="position:fixed">f</span><span>3</span></div></div>
<div id="tall" data-so-ctx="page:p" data-so-node="tall"><i>a</i><i>b</i></div>
<div id="half" data-so-ctx="page:p" data-so-node="half"><i>a</i><i>b</i></div>
<div id="hole" data-so-ctx="page:p" data-so-node="hole"><i>a</i><i>b</i><i>c</i></div>
<h2 data-so-ctx="page:p" data-so-node="head" style="margin:0 0 8px">Title</h2>
<!-- an anchor --><p data-so-ctx="page:p" data-so-node="lead" style="margin:24px 0 0">Text</p>
<div id="sized">
<div data-so-ctx="page:p" data-so-node="endbox" style="width:200px;margin-left:auto;min-height:120px">e</div>
<div style="display:flex;flex-direction:column;align-items:center"><div data-so-ctx="page:p" data-so-node="mid" style="width:200px">m</div></div>
<div style="display:flex;justify-content:flex-end"><span data-so-ctx="page:p" data-so-node="tail" style="display:block;width:50px">t</span></div>
<div style="display:flex;flex-direction:row-reverse;justify-content:start"><span data-so-ctx="page:p" data-so-node="back" style="display:block;width:50px">b</span><span style="display:block;width:50px">c</span></div>
<div style="display:flex;flex-direction:row-reverse"><span data-so-ctx="page:p" data-so-node="back2" style="display:block;width:50px">b</span></div>
<div style="display:flex"><span style="display:block;width:50px;margin-inline-end:auto">s</span><span data-so-ctx="page:p" data-so-node="sib" style="display:block;width:50px">s</span></div>
<div style="display:flex"><span style="display:block;flex-grow:1">s</span><span data-so-ctx="page:p" data-so-node="pushed" style="display:block;width:50px">p</span></div>
<div style="text-align:right"><span data-so-ctx="page:p" data-so-node="inl" style="display:inline-block;width:100px">i</span></div>
<div style="text-align:center"><span data-so-ctx="page:p" data-so-node="inlc" style="display:inline-block;width:100px">i</span></div>
<div data-so-ctx="page:p" data-so-node="jself" style="width:200px;justify-self:end">j</div>
<div style="display:flex;height:300px;align-items:center"><div data-so-ctx="page:p" data-so-node="vmid" style="width:50px;height:100px"></div></div>
<div style="display:flex;height:300px;align-items:flex-end"><div data-so-ctx="page:p" data-so-node="vend" style="width:50px;height:100px"></div></div>
<div style="display:flex;align-items:center"><div data-so-ctx="page:p" data-so-node="vtall" style="width:50px;height:100px"></div><div style="width:50px;height:40px"></div></div>
<div style="display:flex;flex-direction:column;height:300px;justify-content:center"><div data-so-ctx="page:p" data-so-node="cmid" style="height:50px">c</div></div>
<div style="display:flex;flex-direction:column;justify-content:center"><div data-so-ctx="page:p" data-so-node="cfull" style="height:50px">c</div></div>
<div style="height:400px"><div data-so-ctx="page:p" data-so-node="pctmin" style="min-height:50%;box-sizing:border-box">p</div></div>
<div style="width:400px"><div data-so-ctx="page:p" data-so-node="ratioed" style="width:200px;aspect-ratio:2/1"></div><div data-so-ctx="page:p" data-so-node="heldbox" style="width:200px;aspect-ratio:1/1;max-height:150px"></div></div>
<div style="display:flex;width:400px;height:200px"><div data-so-ctx="page:p" data-so-node="stretched" style="width:200px;aspect-ratio:2/1"></div><div style="flex:1">t</div></div>
<div style="display:flex;width:400px;align-items:flex-start"><img data-so-ctx="page:p" data-so-node="flexpic" style="display:block;width:300px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='30'/%3E"><div style="width:300px">t</div></div>
<div style="width:400px"><img data-so-ctx="page:p" data-so-node="minpic" style="display:block;width:220px;min-height:165px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='30'/%3E"></div>
<div style="width:400px"><img data-so-ctx="page:p" data-so-node="photo" style="display:block;width:200px" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='30'/%3E"></div>
<div style="height:400px"><div data-so-ctx="page:p" data-so-node="pctmax" style="max-height:50%">p</div><div data-so-ctx="page:p" data-so-node="vhmax" style="max-height:min(25vh, 480px)">v</div></div>
<div style="display:flex;flex-wrap:wrap;justify-content:center"><span style="display:block;width:600px;flex-grow:1">g</span><span data-so-ctx="page:p" data-so-node="line2" style="display:block;width:600px">l</span></div>
<div style="display:flex;justify-content:space-between"><span data-so-ctx="page:p" data-so-node="sb0" style="display:block;width:50px">a</span><span style="display:block;width:50px">b</span><span data-so-ctx="page:p" data-so-node="sb2" style="display:block;width:50px">c</span></div>
<div style="display:flex"><span style="display:block;flex-grow:1;max-width:100px">g</span><span data-so-ctx="page:p" data-so-node="capgrow" style="display:block;width:50px;margin-left:auto">c</span></div>
<div style="display:flex;flex-direction:column;height:300px"><div style="flex-grow:1">s</div><div data-so-ctx="page:p" data-so-node="cheld" style="height:50px">c</div></div>
<div style="display:flex;flex-direction:column;height:300px;justify-content:space-between"><div data-so-ctx="page:p" data-so-node="csb" style="height:50px">c</div></div>
<div style="display:flex;height:100px;align-items:center"><div data-so-ctx="page:p" data-so-node="vfill" style="width:50px;height:100px"></div></div>
<div style="display:flex"><form style="display:block;width:100px"><input name="getBoundingClientRect"></form><span data-so-ctx="page:p" data-so-node="formsib" style="display:block;width:50px">f</span></div>
<div style="display:flex;flex-wrap:wrap;width:400px"><span data-so-ctx="page:p" data-so-node="ordered" style="display:block;width:100px">o</span><span style="display:block;flex-grow:1;order:-1">g</span></div>
<div style="display:flex;flex-wrap:wrap;width:400px"><span style="display:block;flex-grow:1;margin-right:-20px">g</span><span data-so-ctx="page:p" data-so-node="overlap" style="display:block;width:100px">n</span></div>
<div style="display:flex;flex-wrap:wrap;width:300px;column-gap:150px;justify-content:center"><span data-so-ctx="page:p" data-so-node="gapwrap" style="display:block;width:100px">a</span><span style="display:block;width:60px;margin-left:auto">b</span></div>
<div style="display:flex;flex-wrap:wrap;width:400px"><span style="display:block;flex-grow:1;height:20px;align-self:flex-end">g</span><span data-so-ctx="page:p" data-so-node="high" style="display:block;width:100px;height:20px;align-self:flex-start">t</span><span style="display:block;width:50px;height:100px">x</span></div>
<div style="display:flex;width:500px"><span data-so-ctx="page:p" data-so-node="loosecap" style="display:block;width:100px">n</span><span style="display:block;flex-grow:1;max-width:100%">g</span></div>
<div style="display:flex;width:300px;justify-content:space-between"><span style="display:block;width:180px;flex-shrink:0">a</span><span data-so-ctx="page:p" data-so-node="oversb" style="display:block;width:180px;flex-shrink:0">b</span></div>
<div style="display:flex;flex-direction:column;align-items:center;width:600px"><div style="display:flex;column-gap:8px"><span data-so-ctx="page:p" data-so-node="herobtn" style="display:block;width:100px">a</span><span style="display:block;width:100px">b</span></div></div>
<div style="width:1000px"><div data-so-ctx="page:p" data-so-node="calcmax" style="max-width:calc(60% - 20px)">c</div></div>
<div style="display:flex;flex-direction:column-reverse;justify-content:space-between;height:300px"><div data-so-ctx="page:p" data-so-node="csbr" style="height:50px">c</div></div>
<div style="display:flex;height:max-content;align-items:center"><div data-so-ctx="page:p" data-so-node="mcrow" style="height:100px;width:50px"></div></div>
<div style="display:flex;flex-direction:column;justify-content:center;height:400px"><div><div data-so-ctx="page:p" data-so-node="herostack" style="height:50px">h</div></div></div>
<div style="display:flex;flex-direction:column;min-height:100px"><div style="flex-grow:1"><div data-so-ctx="page:p" data-so-node="sticky" style="height:300px">s</div></div><div data-so-ctx="page:p" data-so-node="footer">f</div></div>
<div style="display:flex;flex-direction:column;height:300px"><div style="flex-grow:1">spacer text</div><div data-so-ctx="page:p" data-so-node="belowtext" style="height:50px">c</div></div>
<div style="display:flex;flex-direction:column;justify-content:center;height:400px"><div style="flex-grow:1"><div data-so-ctx="page:p" data-so-node="slackgrow" style="height:50px">s</div></div></div>
<div style="display:flex;flex-wrap:wrap"><span data-so-ctx="page:p" data-so-node="wrapped" style="display:block;width:50px">w</span></div>
<div style="display:flex"><span data-so-ctx="page:p" data-so-node="grows" style="display:block;flex-grow:1">g</span></div>
<div dir="rtl"><div data-so-ctx="page:p" data-so-node="rtlbox" style="width:200px;height:80px">r</div></div>
<div id="pic" data-so-ctx="page:p" data-so-node="pic"></div>
<div data-so-ctx="page:p" data-so-node="quiet" style="width:200px;height:50px;transition:width 2s,height 2s"><span style="transition:all 2s">q</span></div>
<div data-so-ctx="page:p" data-so-node="moving" style="width:200px;height:40px;transition:opacity 3s linear">m</div>
<div data-so-ctx="page:p" data-so-node="framed" style="width:300px"><iframe srcdoc="<script>window.resized=0;addEventListener('resize',()=>resized++)</script>" style="display:block;width:100%;height:60px;border:0"></iframe></div>
<div id="panel" data-so-ctx="page:p" data-so-node="panelbox" style="height:100px;overflow:auto"><div data-so-ctx="page:p" data-so-node="inpanel" style="height:300px">p</div></div>
<div id="dialog" style="height:100px;overflow:auto"><div><div data-so-ctx="page:p" data-so-node="dlgpic" style="width:200px;aspect-ratio:1/2;max-height:200px"></div></div></div>
<div id="wrappanel" style="height:100px;overflow:auto"><div style="display:flex;flex-wrap:wrap;width:200px"><div data-so-ctx="page:p" data-so-node="wrapitem" style="width:110px;height:80px;flex:none"></div><div style="width:100px;height:80px;flex:none"></div></div></div>
<div id="nestpanel" style="height:100px;overflow:auto"><div style="display:flex;flex-wrap:wrap;width:200px"><div style="width:fit-content;height:80px;flex:none"><div><div data-so-ctx="page:p" data-so-node="nestitem" style="width:110px;height:80px"></div></div></div><div style="width:100px;height:80px;flex:none"></div></div></div>
<div style="width:400px"><div data-so-ctx="page:p" data-so-node="tablebtn" style="display:table;padding:0 20px">Go</div></div>
<div style="display:flex;flex-wrap:wrap;width:400px"><a data-so-ctx="page:p" data-so-node="fitbtn" style="display:inline-flex;width:fit-content;padding:0 20px">Go</a><a style="padding:0 20px">Two</a></div>
<div id="btnpanel" style="height:60px;overflow:auto"><div style="display:flex;flex-wrap:wrap;width:400px"><a data-so-ctx="page:p" data-so-node="pentbtn" style="display:inline-flex;width:fit-content;padding:0 20px">Go</a><a style="padding:0 20px">Two</a></div><div style="display:flex;flex-wrap:wrap;justify-content:center;width:400px"><a data-so-ctx="page:p" data-so-node="midbtn" style="padding:0 20px">Go</a></div><div dir="rtl" style="display:flex;flex-wrap:wrap;width:400px"><a data-so-ctx="page:p" data-so-node="rtlbtn" style="padding:0 20px">Go</a></div><div style="display:flex;flex-direction:row-reverse;justify-content:start;width:400px"><a data-so-ctx="page:p" data-so-node="revbtn" style="padding:0 20px">Go</a></div><div style="display:flex;flex-wrap:wrap;justify-content:space-between;width:400px"><a style="padding:0 20px">One</a><a data-so-ctx="page:p" data-so-node="lastbtn" style="padding:0 20px">Go</a></div><div style="text-align:-webkit-right;width:400px"><a data-so-ctx="page:p" data-so-node="inlbtn" style="display:inline-block;padding:0 20px">Go</a></div><div style="display:flex;width:400px"><a data-so-ctx="page:p" data-so-node="growbtn" style="flex:1;padding:0 20px">Go</a></div><div style="height:300px"></div></div>
<div style="width:320px"><div data-so-ctx="page:p" data-so-node="minctr" style="width:200px;min-width:192px;margin:0 auto">c</div></div>
<div style="width:220px"><div data-so-ctx="page:p" data-so-node="minpad" style="width:200px;min-width:192px;padding:0 10px">m</div></div>
<div style="width:400px"><div data-so-ctx="page:p" data-so-node="minpct" style="min-width:98%">m</div></div>
<div id="sidepanel" style="width:800px;overflow-x:auto"><div data-so-ctx="page:p" data-so-node="sidectr" style="width:600px;margin:0 auto"><div style="width:1200px;height:20px"></div></div></div>
<div id="tallpanel" style="height:200px;overflow:auto"><div style="height:240px"></div><div data-so-ctx="page:p" data-so-node="tallpic" style="width:100px;aspect-ratio:1/3"></div></div>
<div id="rtlpanel" dir="rtl" style="width:200px;overflow-x:auto"><div data-so-ctx="page:p" data-so-node="rtlwide" style="width:600px;height:20px">w</div></div>
<div data-so-ctx="page:p" data-so-node="spinbox" style="width:200px"><span style="display:block;width:20px;animation:spin 1s linear infinite">s</span></div>
<div data-so-ctx="page:p" data-so-node="carwrap" style="width:300px"><div data-so-ctx="page:p" data-so-node="carousel" id="carousel" style="display:flex;overflow-x:auto"><div style="flex:0 0 100%">1</div><div style="flex:0 0 100%">2</div><div style="flex:0 0 100%">3</div></div></div>
<div style="display:flex;width:400px"><div data-so-ctx="page:p" data-so-node="sib1" style="flex:none;width:150px">a</div><div style="container-type:inline-size;flex:1 1 auto"><span class="sibkid" style="display:block">b</span></div></div>
<div style="display:flex;width:400px"><div data-so-ctx="page:p" data-so-node="stripside" style="flex:none;width:150px">t</div><div id="strip" style="flex:1 1 0;min-width:0;display:flex;overflow-x:auto"><div style="flex:0 0 100%">1</div><div style="flex:0 0 100%">2</div></div></div>
<div style="display:flex"><form data-so-ctx="page:p" data-so-node="form1" style="width:200px"><input name="querySelector"><input name="contains"></form></div>
<div data-so-ctx="page:p" data-so-node="cq" style="container-type:inline-size;width:300px"><span class="cqchild" style="display:block;transition:opacity 2s">c</span></div>
<div style="display:flex;justify-content:center;width:600px"><div data-so-ctx="page:p" data-so-node="card" data-so-items="0" style="width:100px">a</div><div data-so-ctx="page:p" data-so-node="card" data-so-items="1" style="width:100px">b</div></div>
<div id="stacked" style="display:flex;flex-direction:column;align-items:flex-start;row-gap:4px;width:400px"><a data-so-ctx="page:p" data-so-node="btn1" id="btn1" style="display:block;box-sizing:border-box;width:340px;padding:10px 20px;text-align:center">See the project</a><a data-so-ctx="page:p" data-so-node="btn2" id="btn2" style="display:block;box-sizing:border-box;width:340px;padding:10px 20px;text-align:center">Book a consultation</a></div>
<div id="readmore" style="width:300px;text-align:center"><p data-so-ctx="page:p" data-so-node="readmore" style="margin:0">Read more</p><div id="further" style="padding-top:32px">Further down</div></div>
<div id="shortp" style="width:300px"><p data-so-ctx="page:p" data-so-node="shortp" style="margin:0;width:200px">Short</p><p id="across" style="margin:0;text-align:justify">Words that run across the whole line below the short one, and on over a second line, a third line and a fourth line, each of them justified to the full width of the paragraph</p></div>
<div id="marginbox" style="width:300px;text-align:center"><p data-so-ctx="page:p" data-so-node="marginp" style="margin:0 0 60px">Spaced</p><p id="afterm" style="margin:0">Right after its margin</p></div>
</div>
</div><script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:1100px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const sel = (node: string) => ({ ctx: 'page:p', node, items: '' });

describe.skipIf(!browserInstalled)('the page’s side of the layout handles', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://layout.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  /** Waits two frames in the page, so a command's effects and the next outline report have landed. */
  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lastReply = (type: string) => page.evaluate<any>(`window.replies.filter((m) => m.type === ${JSON.stringify(type)}).pop()?.payload`);
  const tracks = () =>
    inFrame<number[]>(
      `return getComputedStyle(doc.getElementById('grid')).gridTemplateColumns.split(' ').map((v) => Math.round(parseFloat(v)));`
    );
  const previews = () => inFrame<number>(`return doc.querySelectorAll('style[data-so-spacing]').length;`);
  const preview = (drag: string, node: string, decls: Array<[string, string]>, media: string | null = null) =>
    send('spacingPreview', { drag, desc: sel(node), media, decls });

  beforeEach(async () => {
    await send('spacingPreview', { drag: 'd', clear: true });
    await inFrame(`doc.getElementById('site').textContent = '';`);
    await send('mode', { mode: 'edit' });
  });

  it('reports a selected margin that collapses into a larger one, naming the box whose margin wins (#4513)', async () => {
    await send('track', { selected: sel('head'), hovered: null });
    const report = (await lastReply('rects')).spacing;
    expect(report.margin).toMatchObject({ top: 0, bottom: 8 });
    expect(spacingOf(report)?.collapse).toEqual({ bottom: { px: 24, side: 'top', relation: 'next', desc: sel('lead') } });
    // The margin that wins is drawn as it is; and a box whose margins meet nothing larger reports none.
    await send('track', { selected: sel('lead'), hovered: null });
    expect((await lastReply('rects')).spacing).not.toHaveProperty('collapse');
    await send('track', { selected: sel('grid'), hovered: null });
    expect((await lastReply('rects')).spacing).not.toHaveProperty('collapse');
  });

  it('reports the side a box’s container holds as its width changes, its height as authored, and its min height (#4896)', async () => {
    const sizeOf = async (node: string) => {
      await send('track', { selected: sel(node), hovered: null });
      return (await lastReply('rects')).spacing.layout.size;
    };
    // An auto margin on its left alone: its right edge holds. Made wider into that margin with its shape written, its
    // height follows past its min height.
    expect(await sizeOf('endbox')).toEqual({
      anchor: 'right',
      anchorMax: 'right',
      rise: 'top',
      riseMin: 'top',
      riseRatio: 'top',
      ratioLeast: 120,
      autoHeight: true,
      minHeight: 120,
      maxHeight: null,
      unknownMaxHeight: false,
      shapeBy: 'ratio',
      content: true,
      // Not centred top to bottom; and its width sizing its content box, so its side padding widens it, from its left,
      // one side or both.
      slack: null,
      padGrow: { left: 1, right: 1, both: 1 }
    });
    // Centred across a column stack; packed at the end of a row; in a right-to-left flow.
    expect(await sizeOf('mid')).toMatchObject({ anchor: 'center' });
    // Centred by its auto margins, a min width just under its width: made wider into them, it shows the side it holds.
    expect(await sizeOf('minctr')).toMatchObject({ anchor: 'center', anchorMax: 'center' });
    // Its min width, for a drag to stop on.
    expect((await lastReply('rects')).spacing.layout.width).toMatchObject({ min: 192 });
    // Filling its container, padded, 8px over its min width: narrowed only those 8px, it shows the side it holds.
    expect(await sizeOf('minpad')).toMatchObject({ anchor: 'left' });
    // So with a min width of a share of its container's: 98% of 400px leaves it 8px to narrow by.
    expect(await sizeOf('minpct')).toMatchObject({ anchorMax: 'left' });
    expect(await sizeOf('tail')).toMatchObject({ anchor: 'right' });
    // A reversed row packed at the line's start: what follows it is on its left, and holds it there; packed at its own
    // start, the right.
    expect(await sizeOf('back')).toMatchObject({ anchor: 'left' });
    expect(await sizeOf('back2')).toMatchObject({ anchor: 'right' });
    expect(await sizeOf('rtlbox')).toEqual({
      anchor: 'right',
      anchorMax: 'right',
      rise: 'top',
      riseMin: 'top',
      riseRatio: null,
      ratioLeast: 0,
      autoHeight: false,
      minHeight: 0,
      maxHeight: null,
      unknownMaxHeight: false,
      shapeBy: null,
      content: true,
      slack: null,
      padGrow: { left: 1, right: 1, both: 1 }
    });
    expect(await sizeOf('lead')).toEqual({
      anchor: 'left',
      anchorMax: 'left',
      rise: 'top',
      riseMin: 'top',
      riseRatio: 'top',
      ratioLeast: 20,
      autoHeight: true,
      minHeight: 0,
      maxHeight: null,
      unknownMaxHeight: false,
      shapeBy: null,
      content: true,
      slack: null,
      // Its width holds as its padding grows.
      padGrow: { left: null, right: null, both: null }
    });
    // Pushed to the end of its row by the spare room an item before it takes (an auto margin, or growing).
    expect(await sizeOf('sib')).toMatchObject({ anchor: 'right' });
    expect(await sizeOf('pushed')).toMatchObject({ anchor: 'right' });
    // On a line of text, where the line's alignment puts it; a block, where its own alignment does.
    expect(await sizeOf('inl')).toMatchObject({ anchor: 'right' });
    expect(await sizeOf('inlc')).toMatchObject({ anchor: 'center' });
    expect(await sizeOf('jself')).toMatchObject({ anchor: 'right' });
    // On its own line of a wrapping row, the line's packing says, whatever grows on the line before.
    expect(await sizeOf('line2')).toMatchObject({ anchor: 'center' });
    // A spread line's first and last items keep to its ends.
    expect(await sizeOf('sb0')).toMatchObject({ anchor: 'left' });
    expect(await sizeOf('sb2')).toMatchObject({ anchor: 'right' });
    // Beside a growing item its max width holds, its own auto margin takes the room: its right edge holds.
    expect(await sizeOf('capgrow')).toMatchObject({ anchor: 'right' });
    // Beside a form with a control named for the method that measures it, it is still read.
    expect(await sizeOf('formsib')).toMatchObject({ anchor: 'left' });
    // A grower on its line holds the edge toward it: one moved before it by `order`, one whose negative margin it overlaps,
    // and one that sits lower down the line. Centred alone on its line until it narrows enough for the next item to
    // join it, which moves it elsewhere: nothing is said.
    expect(await sizeOf('ordered')).toMatchObject({ anchor: 'right' });
    expect(await sizeOf('overlap')).toMatchObject({ anchor: 'right' });
    expect(await sizeOf('gapwrap')).toMatchObject({ anchor: null });
    expect(await sizeOf('high')).toMatchObject({ anchor: 'right' });
    // A max width a grower can never reach holds nothing.
    expect(await sizeOf('loosecap')).toMatchObject({ anchor: 'left' });
    // A spread line that overflows packs at its start.
    expect(await sizeOf('oversb')).toMatchObject({ anchor: 'left' });
    // In a row as wide as its items, centred in a column: the row widens with it, both ways.
    expect(await sizeOf('herobtn')).toMatchObject({ anchor: 'center' });
    // A row that wraps keeps its line's packing. One that grows to fill its row takes no width, and narrows toward its
    // start by its max width.
    expect(await sizeOf('wrapped')).toMatchObject({ anchor: 'left' });
    expect(await sizeOf('grows')).toMatchObject({ anchor: null, anchorMax: 'left' });
    // A grid's item, whose area sizes its width, has its height alone.
    expect(await sizeOf('item')).toMatchObject({ anchor: null, rise: 'top' });
    expect(layoutOf((await lastReply('rects')).spacing.layout)?.size).toMatchObject({ anchor: null, rise: 'top' });
    // A max width the page works out from a percentage it does not give in pixels: unknown, rather than none.
    await sizeOf('calcmax');
    expect((await lastReply('rects')).spacing.layout.width).toMatchObject({ max: null, unknownMax: true });
    await sizeOf('lead');
    expect((await lastReply('rects')).spacing.layout.width).toMatchObject({ unknownMax: false });
  });

  it('reports how a box as wide as what it holds grows with its side padding, tried or read from its row', async () => {
    const padOf = async (node: string) => {
      await send('track', { selected: sel(node), hovered: null });
      return (await lastReply('rects')).spacing.layout.size.padGrow;
    };
    // A button in a wrapping row with room beside it, tried: its left holds, one side or both.
    expect(await padOf('fitbtn')).toEqual({ left: 0, right: 0, both: 0 });
    // A table as wide as what it holds, which nothing about its container says: tried, one side and both.
    expect(await padOf('tablebtn')).toEqual({ left: 0, right: 0, both: 0 });
    // In a box scrolled down, where no box is tried wider: read from its row. Packed at the start, centred, at the
    // start of a right-to-left row; one that grows into its row holds its width.
    await inFrame(`doc.getElementById('btnpanel').scrollTop = 40;`);
    await settle();
    expect(await padOf('pentbtn')).toEqual({ left: 0, right: 0, both: 0 });
    expect(await padOf('midbtn')).toEqual({ left: 0.5, right: 0.5, both: 0.5 });
    expect(await padOf('rtlbtn')).toEqual({ left: 1, right: 1, both: 1 });
    expect(await padOf('growbtn')).toEqual({ left: null, right: null, both: null });
    // A reversed row packed at its logical start (the left, here); the last of two spread across a row; inline at the
    // right of its line.
    expect(await padOf('revbtn')).toEqual({ left: 0, right: 0, both: 0 });
    expect(await padOf('lastbtn')).toEqual({ left: 1, right: 1, both: 1 });
    expect(await padOf('inlbtn')).toEqual({ left: 1, right: 1, both: 1 });
    await inFrame(`doc.getElementById('btnpanel').scrollTop = 0;`);
    await settle();
  });

  it('reports which way a box’s bottom goes as its height changes, and a min height the page works out (#4896)', async () => {
    const sizeOf = async (node: string) => {
      await send('track', { selected: sel(node), hovered: null });
      return (await lastReply('rects')).spacing.layout.size;
    };
    // Centred across a taller row: both edges move. Held at its end: its bottom stays. As tall as the row it sizes: down.
    expect(await sizeOf('vmid')).toMatchObject({ rise: 'middle' });
    expect(await sizeOf('vend')).toMatchObject({ rise: null });
    expect(await sizeOf('vtall')).toMatchObject({ rise: 'top' });
    // Centred along a column with room to spare: both move; a column that grows with it: down.
    expect(await sizeOf('cmid')).toMatchObject({ rise: 'middle' });
    expect(await sizeOf('cfull')).toMatchObject({ rise: 'top' });
    // Below an item that grows to fill a fixed column, its bottom holds; alone in a spread column, it keeps to the top.
    expect(await sizeOf('cheld')).toMatchObject({ rise: null });
    expect(await sizeOf('csb')).toMatchObject({ rise: 'top' });
    // Centred in a row of a fixed height it fills: both edges move as it changes.
    expect(await sizeOf('vfill')).toMatchObject({ rise: 'middle' });
    // Alone in a reversed spread column, it keeps to the bottom.
    expect(await sizeOf('csbr')).toMatchObject({ rise: null });
    // Centred in a row as tall as what it holds, which it fills: the row grows down with it.
    expect(await sizeOf('mcrow')).toMatchObject({ rise: 'top' });
    // In a box as tall as its content, centred down a taller column: the box grows both ways, and it with it.
    expect(await sizeOf('herostack')).toMatchObject({ rise: 'middle' });
    // In an item that grows to fill a column: past the column's min height, the item grows down with it; with room
    // to spare in it, the item keeps its height and it its top.
    expect(await sizeOf('sticky')).toMatchObject({ rise: 'top' });
    expect(await sizeOf('slackgrow')).toMatchObject({ rise: 'top' });
    // Below such an item filled by what it holds, it moves nothing out of the way: the column grows down with it. An
    // item holding only a line of text, with room below it, still gives way.
    expect(await sizeOf('footer')).toMatchObject({ rise: 'top' });
    expect(await sizeOf('belowtext')).toMatchObject({ rise: null });
    // A percentage min height is the page's to work out: not given in pixels. Its sizes are its border box's.
    expect(await sizeOf('pctmin')).toMatchObject({ rise: 'top', minHeight: null, content: false });
    // A max height in pixels (viewport units and math too, which the page works out to pixels), and a percentage's not.
    expect(await sizeOf('vhmax')).toMatchObject({ maxHeight: expect.any(Number), unknownMaxHeight: false });
    expect(await sizeOf('pctmax')).toMatchObject({ maxHeight: null, unknownMaxHeight: true });
    // What keeps its shape as its width changes: its own ratio or its picture's, alone; a ratio written with it where a
    // max height holds it; neither where its row stretches it (or its content sizes it).
    expect(await sizeOf('ratioed')).toMatchObject({ shapeBy: 'width' });
    expect(await sizeOf('photo')).toMatchObject({ shapeBy: 'width' });
    // Squeezed by its row narrower than it is asked to be, its height still follows the width it is given; stopped by
    // its min height one way, it keeps its shape the other. But no width a drag writes would show as that width, so it
    // has no side to drag by its width (a max width narrower than its row gives it shows as written: that it has).
    expect(await sizeOf('flexpic')).toMatchObject({ shapeBy: 'width', anchor: null, anchorMax: 'left' });
    expect(await sizeOf('minpic')).toMatchObject({ shapeBy: 'width' });
    expect(await sizeOf('heldbox')).toMatchObject({ shapeBy: 'ratio' });
    expect(await sizeOf('stretched')).toMatchObject({ shapeBy: null });
    expect(await sizeOf('lead')).toMatchObject({ shapeBy: null });
  });

  it('tries a box’s sizes without the page seeing it: nothing left changed, animating or scrolled, no observer told (#4896)', async () => {
    // At the very end of the page, scrolled to the bottom: a box that eases its size changes, watched for any change to
    // it or to the page's head, and for any change of its size.
    await inFrame(`
      const el = doc.querySelector('[data-so-node="quiet"]');
      win.seen = { mutations: 0, resizes: -1 };
      const count = (r) => { win.seen.mutations += r.length; };
      new win.MutationObserver(count).observe(doc.head, { childList: true, subtree: true, attributes: true, characterData: true });
      new win.MutationObserver(count).observe(el, { childList: true, subtree: true, attributes: true, characterData: true });
      new win.ResizeObserver(() => { win.seen.resizes += 1; }).observe(el);
      win.scrollTo(0, doc.documentElement.scrollHeight);
    `);
    await settle();
    const y = await inFrame<number>(`return win.scrollY;`);
    expect(y).toBeGreaterThan(0);
    await send('track', { selected: sel('quiet'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', rise: 'top' });
    await settle();
    expect(
      await inFrame(`
        const el = doc.querySelector('[data-so-node="quiet"]');
        const cs = win.getComputedStyle(el);
        return {
          seen: win.seen,
          y: win.scrollY,
          animating: el.getAnimations({ subtree: true }).length,
          size: [cs.width, cs.height],
          left: [...doc.adoptedStyleSheets].some((s) => s.cssRules.length > 0 && /overflow-anchor|transition/.test([...s.cssRules].map((r) => r.cssText).join(''))),
          sheets: doc.adoptedStyleSheets.length
        };
      `)
    ).toEqual({ seen: { mutations: 0, resizes: 0 }, y, animating: 0, size: ['200px', '50px'], left: false, sheets: 0 });
  });

  it('tries a box only once what it shows stops moving, and never cuts a transition short (#4896)', async () => {
    await inFrame(`doc.querySelector('[data-so-node="moving"]').style.opacity = '0.2';`);
    await settle();
    await send('track', { selected: sel('moving'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, rise: null });
    const running = () =>
      inFrame<[string, number] | null>(
        `const a = doc.querySelector('[data-so-node="moving"]').getAnimations()[0]; return a ? [a.playState, a.currentTime] : null;`
      );
    const [state, at] = (await running())!;
    expect(state).toBe('running');
    await settle();
    expect((await running())![1]).toBeGreaterThan(at);
    // Once it ends, the box is tried without being asked again.
    await inFrame(`doc.querySelector('[data-so-node="moving"]').getAnimations().forEach((a) => a.finish());`);
    await page.waitForTimeout(500);
    await settle();
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', rise: 'top' });
    // An animation that never ends is no transition a try could cut short: the box is tried.
    await send('track', { selected: sel('spinbox'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', rise: 'top' });
    // Nor does a form whose controls are named as the page's own functions stop it.
    await send('track', { selected: sel('form1'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', rise: 'top' });
    // A transition anywhere on the page holds a box's try back, and one cut short by the page wakes it as well.
    try {
      await inFrame(`doc.querySelector('[data-so-node="moving"]').style.opacity = '0.9';`);
      await settle();
      await send('track', { selected: sel('quiet'), hovered: null });
      expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null });
      await inFrame(`doc.querySelector('[data-so-node="moving"]').getAnimations().forEach((a) => a.cancel());`);
      await page.waitForTimeout(500);
      await settle();
      expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', rise: 'top' });
    } finally {
      await inFrame(`doc.getAnimations().forEach((a) => { if (a instanceof win.CSSTransition) a.finish(); });`);
    }
  });

  it('never tries a box with a page of its own in it, a box in a panel scrolled to its end shorter, or starts what a container query eases (#4896)', async () => {
    await send('track', { selected: sel('framed'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, anchorMax: null, rise: null, riseMin: null });
    await settle();
    expect(await inFrame<number>(`return doc.querySelector('[data-so-node="framed"] iframe').contentWindow.resized;`)).toBe(0);
    // Scrolled to the end of its panel: made only taller, the panel keeps its place and says nothing.
    await inFrame(`doc.getElementById('panel').scrollTop = doc.getElementById('panel').scrollHeight;`);
    await settle();
    await inFrame(`
      win.panelScrolls = 0;
      doc.getElementById('panel').addEventListener('scroll', () => win.panelScrolls++);
    `);
    const top = await inFrame<number>(`return doc.getElementById('panel').scrollTop;`);
    expect(top).toBeGreaterThan(0);
    await send('track', { selected: sel('inpanel'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ rise: 'top', riseMin: 'top' });
    expect(await inFrame(`return [doc.getElementById('panel').scrollTop, win.panelScrolls];`)).toEqual([top, 0]);
    // The panel itself, scrolled: not tried while it is, it keeps its place too.
    await send('track', { selected: sel('panelbox'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, rise: null, riseMin: null });
    await settle();
    expect(await inFrame(`return [doc.getElementById('panel').scrollTop, win.panelScrolls];`)).toEqual([top, 0]);
    // A carousel scrolled to its last slide, whose slides are as wide as it is: neither it nor a box around it is
    // tried, since narrowing either would narrow its slides and take its place away.
    await inFrame(`const c = doc.getElementById('carousel'); c.scrollLeft = c.scrollWidth;`);
    await settle();
    const slid = await inFrame<number>(`return doc.getElementById('carousel').scrollLeft;`);
    expect(slid).toBe(600);
    await inFrame(`
      win.slides = 0;
      doc.getElementById('carousel').addEventListener('scroll', () => win.slides++);
    `);
    for (const node of ['carousel', 'carwrap']) {
      await send('track', { selected: sel(node), hovered: null });
      expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, anchorMax: null });
      await settle();
      expect(await inFrame(`return [doc.getElementById('carousel').scrollLeft, win.slides];`)).toEqual([slid, 0]);
    }
    // Nor a box beside a strip scrolled to its end in a row they share, which making the box wider would narrow.
    await inFrame(`const t = doc.getElementById('strip'); t.scrollLeft = t.scrollWidth;`);
    await settle();
    const stripped = await inFrame<number>(`return doc.getElementById('strip').scrollLeft;`);
    expect(stripped).toBe(250);
    await inFrame(`
      win.strips = 0;
      doc.getElementById('strip').addEventListener('scroll', () => win.strips++);
    `);
    await send('track', { selected: sel('stripside'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, anchorMax: null });
    await settle();
    expect(await inFrame(`return [doc.getElementById('strip').scrollLeft, win.strips];`)).toEqual([stripped, 0]);
    // A picture held at its max height in a dialog scrolled to its end: neither narrowed nor written a shape that would
    // shorten it there.
    await inFrame(`doc.getElementById('dialog').scrollTop = doc.getElementById('dialog').scrollHeight;`);
    await settle();
    const down = await inFrame<number>(`return doc.getElementById('dialog').scrollTop;`);
    expect(down).toBe(100);
    await inFrame(`
      win.dialogScrolls = 0;
      doc.getElementById('dialog').addEventListener('scroll', () => win.dialogScrolls++);
    `);
    await send('track', { selected: sel('dlgpic'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null });
    await settle();
    expect(await inFrame(`return [doc.getElementById('dialog').scrollTop, win.dialogScrolls];`)).toEqual([down, 0]);
    // Scrolled back up, it is tried again, and has its handles.
    await inFrame(`doc.getElementById('dialog').scrollTop = 0;`);
    await settle();
    await send('track', { selected: sel('dlgpic'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', shapeBy: 'ratio' });
    // A tall picture 40px from the end of the box it scrolls in: narrowed only as far as that leaves its place (13px, a
    // third of the room, being three times as tall as it is wide), so it keeps its handles and the box its place.
    await inFrame(`doc.getElementById('tallpanel').scrollTop = doc.getElementById('tallpanel').scrollHeight;`);
    await settle();
    await inFrame(`doc.getElementById('tallpanel').scrollTop -= 40;`);
    await settle();
    const tall = await inFrame<number>(`return doc.getElementById('tallpanel').scrollTop;`);
    expect(tall).toBe(300);
    await inFrame(`
      win.tallScrolls = 0;
      doc.getElementById('tallpanel').addEventListener('scroll', () => win.tallScrolls++);
    `);
    await send('track', { selected: sel('tallpic'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left', shapeBy: 'width' });
    await settle();
    expect(await inFrame(`return [doc.getElementById('tallpanel').scrollTop, win.tallScrolls];`)).toEqual([tall, 0]);
    // An item of a wrapping row 12px from the end of the box it scrolls in: narrowed, it would bring the next item up
    // onto its line and take the whole second line away, so it is not narrowed there.
    await inFrame(`doc.getElementById('wrappanel').scrollTop = doc.getElementById('wrappanel').scrollHeight;`);
    await settle();
    await inFrame(`doc.getElementById('wrappanel').scrollTop -= 12;`);
    await settle();
    const wrapped = await inFrame<number>(`return doc.getElementById('wrappanel').scrollTop;`);
    expect(wrapped).toBe(48);
    await inFrame(`
      win.wrapScrolls = 0;
      doc.getElementById('wrappanel').addEventListener('scroll', () => win.wrapScrolls++);
    `);
    await send('track', { selected: sel('wrapitem'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, rise: 'top' });
    await settle();
    expect(await inFrame(`return [doc.getElementById('wrappanel').scrollTop, win.wrapScrolls];`)).toEqual([wrapped, 0]);
    // So with a box inside such an item, as wide as what it holds: narrowing the box narrows the item.
    await inFrame(`doc.getElementById('nestpanel').scrollTop = doc.getElementById('nestpanel').scrollHeight;`);
    await settle();
    await inFrame(`doc.getElementById('nestpanel').scrollTop -= 12;`);
    await settle();
    const nested = await inFrame<number>(`return doc.getElementById('nestpanel').scrollTop;`);
    expect(nested).toBe(48);
    await inFrame(`
      win.nestScrolls = 0;
      doc.getElementById('nestpanel').addEventListener('scroll', () => win.nestScrolls++);
    `);
    await send('track', { selected: sel('nestitem'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null, rise: 'top' });
    await settle();
    expect(await inFrame(`return [doc.getElementById('nestpanel').scrollTop, win.nestScrolls];`)).toEqual([nested, 0]);
    // A centred box in a box scrolled sideways to its end: made wider, it would move what overflows it back, so it is not.
    await inFrame(`const p = doc.getElementById('sidepanel'); p.scrollLeft = p.scrollWidth;`);
    await settle();
    const aside = await inFrame<number>(`return doc.getElementById('sidepanel').scrollLeft;`);
    expect(aside).toBe(500);
    await inFrame(`
      win.sideScrolls = 0;
      doc.getElementById('sidepanel').addEventListener('scroll', () => win.sideScrolls++);
    `);
    await send('track', { selected: sel('sidectr'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null });
    await settle();
    expect(await inFrame(`return [doc.getElementById('sidepanel').scrollLeft, win.sideScrolls];`)).toEqual([aside, 0]);
    // The page scrolled sideways to the end of a box that makes it wide: not narrowed, it keeps the page's place.
    await inFrame(`
      const w = doc.createElement('div');
      w.id = 'widebox';
      w.dataset.soCtx = 'page:p';
      w.dataset.soNode = 'widebox';
      w.style.cssText = 'width:4000px;height:20px';
      doc.body.append(w);
      win.scrollTo(doc.documentElement.scrollWidth, win.scrollY);
    `);
    await settle();
    const across = await inFrame<number>(`return win.scrollX;`);
    expect(across).toBeGreaterThan(0);
    await inFrame(`
      win.pageScrolls = 0;
      win.addEventListener('scroll', () => win.pageScrolls++);
    `);
    await send('track', { selected: sel('widebox'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null });
    await settle();
    expect(await inFrame(`return [win.scrollX, win.pageScrolls];`)).toEqual([across, 0]);
    // Nor is any box made wider while the page is scrolled sideways: a centred one with room to grow is not tried.
    await send('track', { selected: sel('minctr'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null });
    await settle();
    expect(await inFrame(`return [win.scrollX, win.pageScrolls];`)).toEqual([across, 0]);
    await inFrame(`doc.getElementById('widebox').remove(); win.scrollTo(0, win.scrollY);`);
    await settle();
    // Right to left, scrolled to its far end (a negative scroll), a box in a panel is not made narrower.
    await inFrame(`const p = doc.getElementById('rtlpanel'); p.scrollLeft = -(p.scrollWidth - p.clientWidth);`);
    await settle();
    const left = await inFrame<number>(`return doc.getElementById('rtlpanel').scrollLeft;`);
    expect(left).toBeLessThan(-100);
    await inFrame(`
      win.rtlScrolls = 0;
      doc.getElementById('rtlpanel').addEventListener('scroll', () => win.rtlScrolls++);
    `);
    await send('track', { selected: sel('rtlwide'), hovered: null });
    await settle();
    expect(await inFrame(`return [doc.getElementById('rtlpanel').scrollLeft, win.rtlScrolls];`)).toEqual([left, 0]);
    // Narrowed past a container query that changes what it holds, nothing that eases starts.
    await inFrame(`
      win.eased = 0;
      doc.querySelector('.cqchild').addEventListener('transitionrun', () => win.eased++);
    `);
    await send('track', { selected: sel('cq'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left' });
    await settle();
    // Its ::before eases as the query changes it too: nothing of it starts either.
    expect(await inFrame(`return [win.eased, doc.querySelector('.cqchild').getAnimations({ subtree: true }).length];`)).toEqual([0, 0]);
    // Nor in a box beside it, whose container query its width crosses as it is made wider, though that box's own
    // transition is marked important on a stronger selector, as SiteOrigin Studio writes a part's.
    await inFrame(`
      win.sibEased = 0;
      doc.querySelector('.sibkid').addEventListener('transitionrun', () => win.sibEased++);
    `);
    await send('track', { selected: sel('sib1'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'left' });
    await settle();
    expect(await inFrame(`return [win.sibEased, doc.querySelector('.sibkid').getAnimations().length];`)).toEqual([0, 0]);
  });

  it('tries every item of a list where a drag changes them all, and one alone where it changes that one (#4896)', async () => {
    const card = { ctx: 'page:p', node: 'card', items: '0' };
    // One of two centred cards made wider: both its edges move.
    await send('track', { selected: card, hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'center' });
    // Both made wider: the row grows both ways by as much as each card, so the first card's right edge holds.
    await send('track', { selected: card, hovered: null, sizeEvery: true });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'right' });
    // Switched back to this card alone while a drag on every card still shows: what every card was tried as is not
    // taken for it, and once the drag is gone, it is tried alone again.
    await preview('d', 'card', [['width', '120px']]);
    await send('track', { selected: card, hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: null });
    await send('spacingPreview', { drag: 'd', clear: true });
    await send('track', { selected: card, hovered: null });
    expect((await lastReply('rects')).spacing.layout.size).toMatchObject({ anchor: 'center' });
  });

  it('previews the sizes a size handle writes, and nothing a drag never sends (#4896)', async () => {
    const box = () =>
      inFrame<number[]>(`const r = doc.getElementById('pic').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)];`);
    await preview('d', 'pic', [
      ['width', '320px'],
      ['aspect-ratio', '16/9']
    ]);
    expect(await box()).toEqual([320, 180]);
    await preview('d', 'pic', [['min-height', '240px']]);
    expect(await box()).toEqual([300, 240]);
    await preview('d', 'pic', [['height', '100px']]);
    expect(await box()).toEqual([300, 100]);
    for (const decl of [
      ['width', '-10px'],
      ['height', 'calc(10px + 1em)'],
      ['min-height', '10vh'],
      ['aspect-ratio', '0/1'],
      ['aspect-ratio', '16 / 0'],
      ['aspect-ratio', '16/9; color: red']
    ] as Array<[string, string]>) {
      await preview('d', 'pic', [decl]);
      expect(await previews()).toBe(0);
    }
    expect(await box()).toEqual([300, 0]);
  });

  it('keeps a corner’s preview until the page’s stylesheet shows both its width and its shape (#4896)', async () => {
    await send('revision', { revision: 20 });
    await preview('d', 'pic', [
      ['width', '320px'],
      ['aspect-ratio', '16 / 9']
    ]);
    await send('spacingPreview', { drag: 'd', handoff: 20 });
    await settle();
    await inFrame(`doc.getElementById('site').textContent = '#pic{width:320px}';`);
    await settle();
    expect(await previews()).toBe(1);
    await inFrame(`doc.getElementById('site').textContent = '#pic{width:320px;aspect-ratio:16/9}';`);
    await settle();
    expect(await previews()).toBe(0);
    // Its shape shown first, and a width with a height: held for whichever is still to come.
    await send('revision', { revision: 30 });
    await preview('e', 'pic', [
      ['width', '280px'],
      ['height', '120px']
    ]);
    await send('spacingPreview', { drag: 'e', handoff: 30 });
    await settle();
    await inFrame(`doc.getElementById('site').textContent = '#pic{height:120px}';`);
    await settle();
    expect(await previews()).toBe(1);
    await inFrame(`doc.getElementById('site').textContent = '#pic{width:280px;height:120px}';`);
    await settle();
    expect(await previews()).toBe(0);
    // Undo, or any later revision, puts the page back as it is.
    await preview('d', 'pic', [['width', '200px']]);
    await send('spacingPreview', { drag: 'd', handoff: 21 });
    await send('revision', { revision: 22 });
    await settle();
    expect(await previews()).toBe(0);
  });

  it('reports a selected grid’s columns, gaps and how wide it may be', async () => {
    await send('track', { selected: sel('grid'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout).toMatchObject({ kind: 'grid', columnGap: 24, rowGap: 16, packedCols: true, packedRows: true, rows: [40] });
    // 800px wide, less two 24px gaps, shared 1:1:2.
    expect(layout.cols.map(Math.round)).toEqual([188, 188, 376]);
    expect(layout.box).toMatchObject({ width: 800 });
    // Centred by auto margins inside the 1000px its container gives it, its max width sizing its content box.
    expect(layout.width).toEqual({ centered: true, max: 800, unknownMax: false, min: 0, content: true, basis: 1000 });
  });

  it('reports a grid\u2019s items in flow, so a gutter an item spans across is drawn only where it shows (#1478)', async () => {
    await send('track', { selected: sel('span'), hovered: null });
    const layout = layoutOf((await lastReply('rects')).spacing.layout)!;
    const at = (r: { x: number; y: number; width: number; height: number }) => ({
      x: Math.round(r.x - layout.box.x),
      y: Math.round(r.y - layout.box.y),
      width: Math.round(r.width),
      height: Math.round(r.height)
    });
    expect(layout.items.map(at)).toEqual([
      { x: 0, y: 0, width: 210, height: 40 },
      { x: 0, y: 50, width: 100, height: 40 },
      { x: 110, y: 50, width: 100, height: 40 }
    ]);
    const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
    const [column] = gutters(layout, { padding: NONE, border: NONE }, false).filter((g) => g.axis === 'x');
    // The first item spans both columns: their gutter shows only from the row gap down, between the other two.
    expect(at(column.rect)).toEqual({ x: 100, y: 40, width: 10, height: 50 });
    expect(column.pieces!.map(at)).toEqual([{ x: 100, y: 40, width: 10, height: 50 }]);
  });

  it('reports the grid a selected item sits in and the tracks it covers, auto placed or on its own lines (#4897)', async () => {
    await send('track', { selected: sel('wide'), hovered: null });
    const wide = layoutOf((await lastReply('rects')).spacing.layout)!;
    const cell = wide.cell!;
    // Six 100px columns 20px apart, past the wrapper laid out as its children; three 50px rows, two of them implicit.
    expect(cell.cols.map(([from, size]) => [Math.round(from - cell.cols[0][0]), size])).toEqual(
      [0, 120, 240, 360, 480, 600].map((x) => [x, 100])
    );
    expect(cell.rows.map(([from, size]) => [Math.round(from - cell.rows[0][0]), size])).toEqual([
      [0, 50],
      [60, 50],
      [120, 50]
    ]);
    // Auto placed after the first item, four columns wide: its start is where the page put it.
    expect(cell).toMatchObject({ col: [2, 4], row: [1, 1], rtl: false });
    expect(Math.round(wide.box.x - cell.cols[1][0])).toBe(0);
    // Its own start line, and two rows below the row the wide item fills.
    await send('track', { selected: sel('pinned'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [3, 1], row: [2, 2] });
    // Placed by a named area two rows tall (#5940): its box says which tracks the area covers.
    await send('track', { selected: sel('inarea'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [3, 1], row: [1, 2] });
    // Taller than its one-row area, it still covers the area, not the rows its box runs into.
    await send('track', { selected: sel('overarea'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [1, 1], row: [2, 1] });
    // A start line set beside the area moves that edge alone.
    await send('track', { selected: sel('movedarea'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [2, 2], row: [1, 2] });
    // A start line on the area's end line is one track there, as CSS takes coincident lines.
    await send('track', { selected: sel('pastarea'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [3, 1], row: [1, 1] });
    // An end line before the area's start: CSS swaps the two lines.
    await send('track', { selected: sel('backarea'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [1, 1], row: [2, 1] });
    // A grid laid out right to left counts its columns from the right.
    await send('track', { selected: sel('rtlitem'), hovered: null });
    const rtl = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(rtl).toMatchObject({ col: [2, 2], row: [1, 1], rtl: true });
    expect(rtl.cols[0][0]).toBeGreaterThan(rtl.cols[1][0]);
    // A box that is no grid's item reports none.
    await send('track', { selected: sel('grid'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
  });

  it('reports no tracks for an item its box cannot place, and places one in a scrolled grid or over a row with no height', async () => {
    // Three columns wide but 40px across at the end of them: it sits in column 3 of runs 1–3, 2–4 and 3–5 alike.
    await send('track', { selected: sel('narrow'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
    // Scrolled 100px along, the second pair of columns is still columns 3 and 4.
    await inFrame(`doc.getElementById('scroll').scrollLeft = 100;`);
    await send('track', { selected: sel('scrolled'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [3, 2], autoRow: 30 });
    // Its added second row has no height beside a taller first: it still spans both.
    await send('track', { selected: sel('short'), hovered: null });
    const zero = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(zero.row).toEqual([1, 2]);
    expect(zero.rows.map(([, size]) => Math.round(size))).toEqual([80, 0]);
    // Full width, though its box is 40px at the end: its lines say all six columns.
    await send('track', { selected: sel('fullw'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.col).toEqual([1, 6]);
    // An auto-fit grid's collapsed rows are no stops: one row, and the grid's own 20px gap.
    await send('track', { selected: sel('fitrows'), hovered: null });
    const fit = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(fit.rows).toHaveLength(1);
    expect(fit).toMatchObject({ row: [1, 1], rowGap: 20 });
    // Wider than the column its line puts it in, it is still there.
    await send('track', { selected: sel('over'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.col).toEqual([2, 1]);
    // Full width with an implicit fourth column after the grid's three: its box fills three, but a narrow box at the
    // start could fill fewer, so it gets no tracks rather than a count that may be wrong.
    await send('track', { selected: sel('implicitfull'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
    // A real empty row it spans, though its box stops short of it, stays one of its rows.
    await send('track', { selected: sel('tallzero'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.row).toEqual([1, 3]);
    // Two rows of an auto-fit grid, end-aligned: read without the collapsed third row.
    await send('track', { selected: sel('fitend'), hovered: null });
    const end = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(end.row).toEqual([1, 2]);
    expect(end.rows).toHaveLength(2);
    // Rows 2 and 3, the last with no height: read with it, not as the run of rows 1 and 2 that holds its box.
    await send('track', { selected: sel('lastzero'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.row).toEqual([2, 2]);
    // Full width but one column wide at the start: it could be three columns or one, so it gets no tracks.
    await send('track', { selected: sel('fullstart'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
  });

  it('previews a grid item’s lines and spans as a span drag writes them, and nothing else', async () => {
    const placed = () =>
      inFrame<string[]>(
        `const s = getComputedStyle(doc.querySelector('[data-so-node="wide"]')); return [s.gridColumnStart, s.gridColumnEnd, s.gridRowStart, s.gridRowEnd];`
      );
    await send('track', { selected: sel('wide'), hovered: null });
    await preview('d', 'wide', [['grid-column-end', 'span 5']]);
    expect((await placed())[1]).toBe('span 5');
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [2, 5] });
    await preview('d', 'wide', [
      ['grid-column-start', '3'],
      ['grid-column-end', 'span 2'],
      ['grid-row-start', 'span 2'],
      ['grid-row-end', 'span 2']
    ]);
    expect(await placed()).toEqual(['3', 'span 2', 'span 2', 'span 2']);
    // Lines a drag never writes: past twelve, counted from the end, a named line, or a span with no count.
    for (const [k, v] of [
      ['grid-column-end', 'span 13'],
      ['grid-column-start', '-1'],
      ['grid-column-start', '0'],
      ['grid-row-start', 'span 0'],
      ['grid-row-end', '1 / 3'],
      ['grid-column', '1 / -1']
    ]) {
      await preview('d', 'wide', [[k, v]]);
      expect(await previews()).toBe(0);
    }
  });

  it('reports a stack’s items in flow, and margins of a length as not centring it', async () => {
    await send('track', { selected: sel('row'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout).toMatchObject({ kind: 'flex', column: false, wrap: false, spread: false, columnGap: 20 });
    // The absolutely placed item takes no gap.
    expect(layout.items.map((r: { x: number }) => Math.round(r.x - layout.box.x))).toEqual([0, 120, 240]);
    expect(layout.width).toMatchObject({ centered: false, max: null });
  });

  it('measures a style that is a percentage against the width it is taken of', async () => {
    const measure = async (basis?: string) => {
      await send('measureSpace', { requestId: `m-${basis}`, vars: ['--so-container-half', '--so-space-lg'], desc: sel('grid'), basis });
      return (await lastReply('spaceMeasured')).px;
    };
    // The grid's container gives it 1000px; its own content is 800px wide; the page is 1100px wide.
    expect(await measure('parent')).toEqual([500, 24]);
    expect(await measure('box')).toEqual([400, 24]);
    expect(await measure(undefined)).toEqual([550, 24]);
    expect(await inFrame<number>(`return doc.documentElement.children.length;`)).toBe(2);
  });

  it('previews only what a drag can write: fr columns as the stylesheet writes them, gaps and widths of no less than nothing', async () => {
    await preview('d', 'grid', [['grid-template-columns', 'minmax(0, 1fr) minmax(0, 0.5fr) minmax(0, 2.5fr)']]);
    expect(await tracks()).toEqual([188, 94, 470]);
    await preview('d', 'grid', [['grid-template-columns', 'repeat(3, 1fr)']]);
    expect(await previews()).toBe(0);
    expect(await tracks()).toEqual([188, 188, 376]);
    await preview('d', 'grid', [
      ['max-width', 'var(--so-container-half)'],
      ['column-gap', '0']
    ]);
    expect(await inFrame<string[]>(`const s = getComputedStyle(doc.getElementById('grid')); return [s.maxWidth, s.columnGap];`)).toEqual([
      '50%',
      '0px'
    ]);
    await preview('d', 'row', [['column-gap', '-4px']]);
    expect(await previews()).toBe(0);
    await preview('d', 'row', [
      ['row-gap', '12px'],
      ['margin-block-start', '-4px']
    ]);
    expect(await inFrame<string[]>(`const s = getComputedStyle(doc.getElementById('row')); return [s.rowGap, s.marginTop];`)).toEqual([
      '12px',
      '-4px'
    ]);
  });

  it('keeps a column preview until the page’s stylesheet shows every column, not only the first', async () => {
    // The second divider moved: the first column is as wide either way.
    await preview('d', 'grid', [['grid-template-columns', 'minmax(0, 1fr) minmax(0, 0.5fr) minmax(0, 2.5fr)']], '(min-width: 768px)');
    expect(await tracks()).toEqual([188, 94, 470]);
    await send('revision', { revision: 7 });
    await send('spacingPreview', { drag: 'd', handoff: 7 });
    await settle();
    // The page has the saved revision, but not yet the stylesheet it brings.
    expect(await previews()).toBe(1);
    expect(await tracks()).toEqual([188, 94, 470]);
    await inFrame(`doc.getElementById('site').textContent = '#grid{grid-template-columns:minmax(0,1fr) minmax(0,0.5fr) minmax(0,2.5fr)}';`);
    await settle();
    expect(await previews()).toBe(0);
    expect(await tracks()).toEqual([188, 94, 470]);
  });

  it('works out percentage gaps and max widths in pixels, each gap along its own side', async () => {
    await send('track', { selected: sel('pct'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    // 50% of the 1000px container: 500px wide, 216px tall; 10% gaps are 50px across and 21.6px down.
    expect(layout.box).toMatchObject({ width: 500, height: 216 });
    expect(layout.columnGap).toBeCloseTo(50, 1);
    expect(layout.rowGap).toBeCloseTo(21.6, 1);
    // Named lines are read past, and "safe start" keeps the columns at the start.
    expect(layout.cols.map(Math.round)).toEqual([225, 225]);
    expect(layout.packedCols).toBe(true);
    // An auto margin on one side alone does not centre it.
    expect(layout.width).toEqual({ centered: false, max: 500, unknownMax: false, min: 0, content: true, basis: 1000 });
    expect(layout.inner).toEqual({ x: layout.box.x, y: layout.box.y, width: 500, height: 216 });
    // Row gap styles are measured against the box's height, as its percentage row gap is.
    await send('measureSpace', { requestId: 'tall', vars: ['--so-container-half'], desc: sel('pct'), basis: 'boxHeight' });
    expect((await lastReply('spaceMeasured')).px).toEqual([108]);
  });

  it('leaves a percentage row gap unknown in a stack as tall as its content, which lays it out as nothing', async () => {
    await send('track', { selected: sel('tall'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout.rowGap).toBeNull();
    // The stack's items touch: the page gave the gap no room.
    expect(layout.items.map((r: { y: number }) => Math.round(r.y - layout.box.y))).toEqual([0, 100]);
    // A percentage style is worth nothing as its row gap, so it is no stop to snap to.
    await send('measureSpace', {
      requestId: 'tall',
      vars: ['--so-container-half', '--so-space-lg'],
      desc: sel('tall'),
      basis: 'boxHeight'
    });
    expect((await lastReply('spaceMeasured')).px).toEqual([0, 24]);
    // A percentage height inside a box as tall as its content is no set height either.
    await send('track', { selected: sel('half'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.rowGap).toBeNull();
  });

  it('reports no columns for a grid with an empty column between others, whose gaps it cannot place', async () => {
    await send('track', { selected: sel('hole'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.cols).toEqual([]);
  });

  it('leaves out the empty columns as many as fit collapses, and the width of a grid\u2019s own item', async () => {
    await send('track', { selected: sel('fit'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.cols.map(Math.round)).toEqual([330, 330]);
    await send('track', { selected: sel('item'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.width).toBeUndefined();
  });

  it('reports items laid out as a wrapper\u2019s children, and none taken out of the flow', async () => {
    await send('track', { selected: sel('flat'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout.items.map((r: { x: number }) => Math.round(r.x - layout.box.x))).toEqual([0, 58, 116]);
  });

  it('measures in a box of its own, whatever the page\u2019s rules say, and never inside the page\u2019s body', async () => {
    await inFrame(
      `win.__bodyChanges = 0; win.__watch = new win.MutationObserver((r) => (win.__bodyChanges += r.length)); win.__watch.observe(doc.body, { childList: true, subtree: true });`
    );
    await send('measureSpace', { requestId: 'iso', vars: ['--so-container-half'], desc: sel('grid'), basis: 'parent' });
    expect((await lastReply('spaceMeasured')).px).toEqual([500]);
    expect(await inFrame<number>(`win.__watch.disconnect(); return win.__bodyChanges;`)).toBe(0);
  });

  it('shows no preview under a media query a drag never sends', async () => {
    await preview('d', 'grid', [['column-gap', '0']], 'screen and (min-width: 1px)');
    expect(await previews()).toBe(0);
  });

  it('keeps a preview until the page has the saved revision, even when the page already shows the same', async () => {
    await send('revision', { revision: 10 });
    await preview('d', 'grid', [['grid-template-columns', 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 2fr)']], '(min-width: 768px)');
    await send('spacingPreview', { drag: 'd', handoff: 12 });
    await settle();
    expect(await previews()).toBe(1);
    await send('revision', { revision: 12 });
    await settle();
    expect(await previews()).toBe(0);
  });

  it('reads the selected stack\u2019s children and never the hovered box\u2019s, and nothing while the pointer rests on one element', async () => {
    await send('track', { selected: sel('row'), hovered: null });
    await inFrame(`
      const orig = win.Element.prototype.getBoundingClientRect;
      win.__reads = new win.Map();
      win.__orig = orig;
      win.Element.prototype.getBoundingClientRect = function () { win.__reads.set(this, (win.__reads.get(this) || 0) + 1); return orig.call(this); };
    `);
    const readsOf = (selector: string) =>
      inFrame<number>(
        `return [...doc.querySelectorAll(${JSON.stringify(selector)})].reduce((n, el) => n + (win.__reads.get(el) || 0), 0);`
      );
    try {
      await send('track', { selected: sel('row'), hovered: sel('grid') });
      expect(await readsOf('#row > span')).toBeGreaterThan(0);
      expect(await readsOf('#grid > p')).toBe(0);
      // The pointer comes to rest on one element: once it is there, moving on it reads nothing and reports nothing.
      const move = () => inFrame(`doc.querySelector('#row > span').dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true }));`);
      await move();
      await settle();
      await inFrame(`win.__reads.clear();`);
      const reports = await page.evaluate(`window.replies.filter((m) => m.type === 'rects').length`);
      for (let i = 0; i < 3; i++) await move();
      await settle();
      expect(await inFrame<number>(`return [...win.__reads.values()].reduce((a, b) => a + b, 0);`)).toBe(0);
      expect(await page.evaluate(`window.replies.filter((m) => m.type === 'rects').length`)).toBe(reports);
    } finally {
      await inFrame(`win.Element.prototype.getBoundingClientRect = win.__orig;`);
    }
  });
  describe('a margin handle keeps off the words beside the selection (#6725)', () => {
    type Box = { left: number; top: number; width: number; height: number };
    const half = hitHalves({ kind: 'margin', axis: 'y' });
    /** A handle's press target, centred on `at`. */
    const target = (at: { x: number; y: number }): Box => ({
      left: at.x - half.hx,
      top: at.y - half.hy,
      width: half.hx * 2,
      height: half.hy * 2
    });
    const overlap = (a: Box, b: Box) =>
      Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 0.5;
    /** The lines of `id`'s text as the page lays them out, on screen at zoom `z` (not as the bridge reports them). */
    const lines = (id: string, z: number) =>
      inFrame<Box[]>(
        `const r = doc.createRange(); r.selectNodeContents(doc.getElementById(${JSON.stringify(id)})); return [...r.getClientRects()].map((b) => ({ left: b.left * ${z}, top: b.top * ${z}, width: b.width * ${z}, height: b.height * ${z} }));`
      );
    /**
     * Selects `node` at zoom `z` and places its margin handle on `side` as the canvas does: where SpacingHandles puts it
     * (beside the padding handle on that side, or on its margin's outer edge), then off the words the page reports
     * around the selection (marginsOffWords, as SpacingHandles' last placement pass).
     */
    const marginHandle = async (node: string, side: 'top' | 'bottom', z: number) => {
      await send('chromeScale', { scale: z });
      await send('track', { selected: sel(node), hovered: null });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const report: any = await lastReply('rects');
      const spacing = spacingOf(report.spacing)!;
      const toBox = (b: { x: number; y: number; width: number; height: number }): Box => ({
        left: b.x * z,
        top: b.y * z,
        width: b.width * z,
        height: b.height * z
      });
      const box = toBox(report.selected[0]);
      const size = await inFrame<{ w: number; h: number }>(`return { w: win.innerWidth, h: win.innerHeight };`);
      const view = { left: 0, top: 0, right: size.w * z, bottom: size.h * z, covers: [] };
      const pad = paddingGripAt(box, spacing.border, spacing.padding, side, z);
      const at = marginGripAt(box, spacing.margin[side], side, z, pad);
      const m = side === 'top' ? spacing.margin.top * z : spacing.margin.bottom * z;
      const band = { left: box.left, width: box.width, top: side === 'top' ? box.top - m : box.top + box.height, height: m };
      const grip = { id: `spacing-margin-${side}`, kind: 'margin' as const, axis: 'y' as const, at, bands: [band] };
      const placed = marginsOffWords([grip], (report.marginNearby ?? []).map(toBox), view, [], box)[0]?.at ?? null;
      return { at, placed, box };
    };
    const scrollTo = (id: string) => inFrame(`doc.getElementById(${JSON.stringify(id)}).scrollIntoView({ block: 'center' });`);

    afterAll(async () => {
      await send('chromeScale', { scale: 1 });
      await inFrame(`win.scrollTo(0, 0);`);
    });

    it.each([0.75, 1, 1.5])('slides the handle between two stacked buttons off the other’s label, at %sx', async (z) => {
      await scrollTo('stacked');
      for (const [node, side, other] of [
        ['btn1', 'bottom', 'btn2'],
        ['btn2', 'top', 'btn1']
      ] as const) {
        const label = await lines(other, z);
        const { at, placed, box } = await marginHandle(node, side, z);
        // Where it stood before, in the middle of its edge, it covered the label.
        expect(label.some((l) => overlap(target(at), l))).toBe(true);
        // Slid along its edge, still level with it and over the box, clear of every line of the label.
        expect(placed).not.toBeNull();
        expect(placed!.y).toBe(at.y);
        expect(placed!.x).toBeGreaterThanOrEqual(box.left);
        expect(placed!.x).toBeLessThanOrEqual(box.left + box.width);
        expect(label.filter((l) => overlap(target(placed!), l))).toEqual([]);
      }
    });

    it('keeps off words further below than the outline looks, as far as the handle reaches', async () => {
      await scrollTo('readmore');
      // The outline and the grip on it still read only the words within its own reach.
      await send('chromeScale', { scale: 1 });
      await send('track', { selected: sel('readmore'), hovered: null });
      const outlineWords: Array<{ y: number }> = (await lastReply('rects')).selNearby ?? [];
      const sel0 = (await lastReply('rects')).selected[0];
      expect(outlineWords.every((b) => b.y < sel0.y + sel0.height + 30)).toBe(true);
      const further = await lines('further', 1);
      const { at, placed } = await marginHandle('readmore', 'bottom', 1);
      expect(further.some((l) => overlap(target(at), l))).toBe(true);
      expect(placed).not.toBeNull();
      expect(further.filter((l) => overlap(target(placed!), l))).toEqual([]);
    });

    it('keeps off words just past a wide margin, which the handle stands on the outer edge of', async () => {
      await scrollTo('marginbox');
      const after = await lines('afterm', 1);
      const { at, placed, box } = await marginHandle('marginp', 'bottom', 1);
      expect(at.y).toBeCloseTo(box.top + box.height + 60, 0);
      expect(after.some((l) => overlap(target(at), l))).toBe(true);
      expect(placed).not.toBeNull();
      expect(after.filter((l) => overlap(target(placed!), l))).toEqual([]);
    });

    it('leaves the handle out where the words cover the whole of its edge', async () => {
      await scrollTo('shortp');
      const { placed } = await marginHandle('shortp', 'bottom', 1);
      expect(placed).toBeNull();
    });
  });
});
