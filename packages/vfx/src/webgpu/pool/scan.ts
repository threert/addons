/** All lanes, including inactive lanes of the last tile, reach every barrier. */
export const scan = `
fn inclusive(lane:u32,value:u32)->u32 {
  tile[lane]=value;
  workgroupBarrier();
  for(var span=1u;span<TILE;span*=2u){
    let left=tile[lane-min(lane,span)];
    workgroupBarrier();
    if(lane>=span){tile[lane]+=left;}
    workgroupBarrier();
  }
  return tile[lane];
}`
