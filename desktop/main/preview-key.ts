// Electron supplies BGRA on Linux. Only follow magenta connected to the border,
// preserving interior accents even when they have the same colour.
export function clearMagenta(bitmap:Buffer,width:number,height:number){
  const n=width*height;
  if(!Number.isSafeInteger(n)||n<1||n>1024**2||bitmap.length!==4*n) throw Error("Invalid preview size.");
  const queue=new Uint32Array(n);
  let head=0,tail=0;
  function visit(i:number){
    const at=4*i;
    const b=bitmap[at]!,g=bitmap[at+1]!,r=bitmap[at+2]!;
    if(!bitmap[at+3] || Math.min(r,b)-g<35 || Math.abs(r-b)>100) return;
    bitmap.fill(0,at,at+4);
    queue[tail++]=i;
  }
  for(let i=0;i<width;i++){visit(i);visit(n-width+i);}
  for(let i=0;i<n;i+=width){visit(i);visit(i+width-1);}
  while(head<tail){
    const i=queue[head++]!;
    if(i%width)visit(i-1);
    if((i+1)%width)visit(i+1);
    if(i>=width)visit(i-width);
    if(i+width<n)visit(i+width);
  }
  if(!tail || tail===n) throw Error("No separable magenta border. Use Save PNG instead.");
  return bitmap;
}
