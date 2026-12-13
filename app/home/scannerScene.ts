// Orthographic projection. Coordinates are in the conveyor's frame, z is up.
type Point = [number, number, number];
type Paint = string | CanvasGradient;
type Material = [string, string, string, string];

const steel: Material = ["#38465a","#1d2634","#8191a8","#b0bdd0"];
const graphite: Material = ["#18202d","#0f1521","#263346","#53637a"];
const porcelain: Material = ["#8e9eb6","#586a86","#dae5f3","#f4f9ff"];
const rubber: Material = ["#0e141e","#090f19","#141c27","#354154"];
const glass: Material = ["#1766da","#103e9b","#4a98ff","#9cdcff"];

export function drawScanner(ctx: CanvasRenderingContext2D, time: number, yaw: number, pitch: number, decision?: string) {
  const azimuth = .61 + yaw;
  const elevation = .51 + pitch;
  const a = Math.cos(azimuth), b = Math.sin(azimuth);
  const c = Math.cos(elevation), d = Math.sin(elevation);
  const sx = b >= 0 ? 1 : -1, sy = a >= 0 ? 1 : -1;
  const point = ([x,y,z]: Point) => [320 + a*x - b*y, 285 + d*(b*x + a*y) - c*z] as const;
  ctx.setTransform(ctx.canvas.width/640,0,0,ctx.canvas.height/458,0,0);
  ctx.clearRect(0,0,640,458);
  ctx.lineJoin = "round";
  const path = (nodes: Point[], fill: Paint | null, edge?: string, width=.7) => {
    ctx.beginPath();
    for (const node of nodes) ctx.lineTo(...point(node));
    if (fill) {ctx.closePath();ctx.fillStyle=fill;ctx.fill();}
    if (edge) {ctx.strokeStyle=edge;ctx.lineWidth=width;ctx.stroke();}
  };
  const line = (start:Point,end:Point,color:string,width=1) => path([start,end],null,color,width);
  function box(x:number,y:number,z:number,w:number,h:number,t:number,mat:Material) {
    const x1=x-w/2*sx, x2=x+w/2*sx, y1=y-h/2*sy, y2=y+h/2*sy, top=z+t;
    const stroke=mat[3];
    path([[x2,y1,z],[x2,y2,z],[x2,y2,top],[x2,y1,top]],mat[1],stroke);
    path([[x1,y2,z],[x2,y2,z],[x2,y2,top],[x1,y2,top]],mat[0],stroke);
    path([[x1,y1,top],[x2,y1,top],[x2,y2,top],[x1,y2,top]],mat[2],stroke);
  }
  const halo=(x:number,y:number,z:number,r:number,color:string)=>{
    const [u,v]=point([x,y,z]);
    const g=ctx.createRadialGradient(u,v,0,u,v,r);
    g.addColorStop(0,color);g.addColorStop(1,"transparent");
    ctx.fillStyle=g;ctx.fillRect(u-r,v-r,r*2,r*2);
  };
  // Registration marks and the traces on the floor.
  ctx.save();
  ctx.globalAlpha=.58;
  for(let i=-10;i<=10;i++){
    line([i*40,-400,-32],[i*40,400,-32],"#253345",.65);
    line([-480,i*40,-32],[480,i*40,-32],"#253345",.65);
  }
  for(let i=-4;i<=4;i++)for(let j=-2;j<=2;j++){
    const x=i*80,y=j*80;
    line([x-3,y,-32],[x+3,y,-32],"#8b9ab0",.8);
    line([x,y-3,-32],[x,y+3,-32],"#8b9ab0",.8);
  }
  ctx.restore();
  for(const s of [-1,1]){
    for(let i=0;i<3;i++){
      const x=(268+12*i)*s, y=(43+12*i)*s;
      path([[205*s,y,-31],[x,y,-31],[x,148*s,-31],[(x+136*s),148*s,-31]],null,"#496e9e",.8);
      halo(x,y,-31,4,"#b2e7ff");
    }
  }
  halo(0,0,24,237,"#0c4aada0");
  // Raised rail, feet and a row of individually lit rollers.
  for(const end of [-1,1])for(const side of [-1,1])
    box(end*189,side*74,-31,46,36,20,rubber);
  box(0,0,-16,451,188,20,graphite);
  box(0,0,4,464,196,11,steel);
  box(0,0,15,460,190,9,rubber);
  for(let i=-14;i<=14;i++){
    const x=i*15;
    box(x,0,24,12,154,5,graphite);
    line([x-2,-76,29],[x-2,76,29],"#778aa3",2);
    line([x+4,-76,29],[x+4,76,29],"#455166",1);
  }
  for(const side of [-sy,sy]){
    box(0,side*90,15,466,17,23,steel);
    box(0,side*90,38,468,18,4,porcelain);
    for(let i=-11;i<=11;i++){
      const x=20*i;
      line([x,side*94,42],[x,side*(i%5===0 ? 82 : 89),42],"#344459",1.3);
    }
    for(const end of [-1,1]){
      box(end*213,side*90,15,33,19,30,graphite);
      for(let i=0;i<3;i++)line([end*213-10+i*7,side*84,45],[end*213-5+i*7,side*95,45],"#b9d3ee",2);
    }
    if(side===sy){
      for(let i=-9;i<=9;i++)line([i*20,side*99,19],[i*20,side*99,33],"#172031",2);
      for(const end of [-1,1]){
        line([end*156,side*100,26],[end*187,side*100,26],"#6ebfff",3);
        halo(end*171,side*100,26,23,"#1688ff8c");
      }
    }
  }
  // The inspection head sweeps over the package on a linear track.
  const head=74*Math.sin(time*.93-.65);
  function tower(side:number) {
    box(head,side*95,27,66,34,34,graphite);
    box(head,side*95,61,50,27,150,steel);
    box(head,side*95,76,52,28,116,porcelain);
    box(head,side*110,91,32,4,86,graphite);
    for(let j=0;j<12;j++)line([head-10,side*113,98+j*6],[head+10,side*113,98+j*6],"#50637b",2.2);
    line([head,side*80,49],[head,side*80,204],"#96edff",3);
    for(const edge of [-1,1])
      line([head+edge*26.5,side*85,78],[head+edge*26.5,side*85,190],"#2b80fb",2);
  }
  tower(-sy);
  const height = 38+3*Math.sin(time*1.4);
  const top=height+132;
  halo(0,0,94,150,"#2385ff99");
  box(0,0,height,132,132,132,glass);
  for(const side of [0,1]){
    const face=(u:number,v:number):Point=>side?[66*sx,u,height+v]:[u,66*sy,height+v];
    const g=ctx.createLinearGradient(...point(face(0,0)),...point(face(0,132)));
    g.addColorStop(0,side?"#051839":"#0b265f");g.addColorStop(.76,side?"#093583":"#135ecb");g.addColorStop(1,side?"#155eb7":"#398dff");
    path([face(-66,0),face(66,0),face(66,132),face(-66,132)],g,"#8fd1ff",1.3);
    for(let i=-60;i<=60;i+=6){
      line(face(i,4),face(i,128),"#c9ecff25",.7);
      line(face(-62,i+66),face(62,i+66),"#b8eaff29",.65);
    }
    for(const k of [-1,1]){
      line(face(k*59,8),face(k*59,124),"#75baff",.9);
      line(face(-59,66+k*58),face(59,66+k*58),"#75baff",.9);
    }
    // Four tiles echo the editor's Extensions view.
    for(const [u,v] of [[-18,48],[18,48],[-18,84],[22,88]]){
      const diamond = v===88;
      const corners=diamond?[[0,20],[20,0],[0,-20],[-20,0]]:[[-14,-14],[14,-14],[14,14],[-14,14]];
      path(corners.map(([du,dv])=>face((u+du)*(side?-sx:sy),v+dv)),diamond?"#a3eaff":"#edf8ff","#fff");
    }
  }
  for(let i=-61;i<=61;i+=6){
    line([i,-63,top],[i,63,top],"#b1deff68",.7);
    line([-63,i,top],[63,i,top],"#b1deff68",.7);
  }
  for(const side of [-1,1]){
    line([side*57,-57,top],[side*57,57,top],"#c7edff",1);
    line([-57,side*57,top],[57,side*57,top],"#c7edff",1);
  }
  // Luminous section through the package connects the carriage to the object.
  const beam=ctx.createLinearGradient(...point([head,0,200]),...point([head,0,32]));
  beam.addColorStop(0,"#77ddffac");beam.addColorStop(.52,"#54beff28");beam.addColorStop(1,"#199dff88");
  path([[head,-81,32],[head,81,32],[head,81,204],[head,-81,204]],beam,"#7cf6ff");
  if(Math.abs(head)<66){
    line([head,-66,top],[head,66,top],"#d0ffff",3);
    line([head,66*sy,top],[head,66*sy,height],"#87faff",2);
    halo(head,66*sy,top,36,"#62ebff9c");
  }
  tower(sy);
  box(head,0,198,54,227,11,graphite);
  box(head,0,209,55,230,17,porcelain);
  box(head,0,226,38,146,3,steel);
  line([head+28*sx,-78,205],[head+28*sx,78,205],"#99faff",3.2);
  for(let k=-9;k<=9;k++)line([head-12,k*7,229],[head+12,k*7,229],"#1e2d48",3);
  const led=decision==="allow"?"#68f8cc":decision==="block"?"#ff6f74":"#ffbd68";
  line([head-15,116*sy,217],[head+15,116*sy,217],led,4);
  halo(head,116*sy,217,18,led+"77");
}
