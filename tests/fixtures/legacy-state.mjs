// Fabricated fixture only; no real user, habit, activity or media records.
export const legacy = {
  habits:[
    {id:'h_a',name:'Example A',category:'Example',options:[
      {id:'o_a',label:'Example option',points:3,pointsHistory:[
        {before:'2026-12-30',points:2},{before:'2027-01-02',points:0}
      ], futureOptionField:{keep:true}}]},
    {id:'h_b',name:'Example B',category:'Example',options:[{id:'o_b',label:'Example B option',points:-1}]}
  ],
  entries:{
    '2026-12-29':{h_a:'o_a',h_b:'o_b'},
    '2026-12-30':{h_a:'o_a'},
    '2027-01-02':{h_a:'o_a'},
    '2027-01-03':{h_missing:'o_gone',h_b:'o_deleted'},
    '2027-01-04':{h_a:null}
  },
  happiness:{'2027-01-05':7},
  media:[{id:'m_a',title:'Synthetic work',type:'book',info:{pages:99}}],
  mediaLog:{'2026-12-29':{h_a:'m_a'}},
  garmin:{habit:'h_b',from:'2026-12-29',done:{fixture_activity:true}},
  unknownExtension:{keep:['x',null,7]}
};
export const cloneLegacy=()=>structuredClone(legacy);
