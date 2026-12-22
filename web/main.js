const $=id=>document.getElementById(id)
const make=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text})
const selected=()=>Array.from(document.querySelectorAll('input:checked'),el=>el.value)
let data=[],urls=[]
function sample(){
  return new Blob(['\ufeff生效日期,员工编号,姓名,工作职责,所属部门,上级部门,是否今日值班\n'+
    ['001,林立,劳保与安全帽,安监组,安全部,是','002,陈华,消防,消防组,安全部,否','003,周安,应急值班,调度组,安全部,是'].map(r=>$('day').value+','+r).join('\n')])
}
async function init(){
  const c=await (await fetch('/config')).json()
  $('state').textContent=c.ready?c.model:'未配置密钥 · 可模拟'
  $('day').value=c.day
  $('day').onchange=()=>{$('sample').href=URL.createObjectURL(sample())}
  $('day').onchange()
  for(const [code,[name,level]] of Object.entries(c.risks)){
    const label=make('label',code+' '+name+' · '+level)
    label.prepend(Object.assign(make('input',''),{type:'checkbox',checked:true,value:code}))
    $('options').append(label)
  }
  $('options').onchange=()=>$('count').textContent='监控风险 · 已选 '+selected().length+' 项'
  $('options').onchange()
  $('run').onclick=()=>start(false)
  $('demo').onclick=()=>start(true)
}
function render(r,file){
  const card=make('article',''),box=make('div',''),url=URL.createObjectURL(file)
  urls.push(url)
  card.append(Object.assign(make('img',''),{src:url}),box)
  box.append(make('b',r.file))
  if(r.error || !r.agent1) box.append(make('strong','　'+(r.error||'模型调用或解析失败，请复核')))
  else if(r.agent1.uncertain) box.append(make('strong','　画面存疑，请复核'))
  else if(!r.agent2.length) box.append(make('p','未检出勾选风险'))
  for(const a of r.agent2||[]){
    const t=a.risk,p=a.person
    box.append(make('h3',t.level+'风险 · '+t.code+' '+t.name),make('p',t.evidence),
      make('strong',a.reason+(p?'　'+p.name+' / '+p.id+' · 今日值班　#'+a.ticket:'')))
  }
  const d=make('details','')
  d.append(make('summary','双 Agent 输出 JSON'),make('pre',JSON.stringify(r,null,2)))
  box.append(d)
  $('results').append(card)
}
async function start(demo){
  const codes=selected(),day=$('day').value
  let files=Array.from($('folder').files).filter(f=>/\.(jpe?g|png|webp|bmp)$/i.test(f.name))
  const sheet=demo?sample():$('sheet').files[0]
  if(demo){
    const cv=document.createElement('canvas'),ctx=cv.getContext('2d')
    files=await Promise.all(['R01','R06','CLEAR'].map(async name=>{
      ctx.fillStyle='#143a49';ctx.fillRect(0,0,300,150);ctx.fillStyle='#78ead0';ctx.font='24px sans-serif'
      ctx.fillText('DEMO / '+name,45,85)
      return new File([await new Promise(ok=>cv.toBlob(ok))],name+'.png')
    }))
  }
  if(!codes.length||!files.length||!sheet||!day)return alert('请选择图片文件夹、值班表、日期及风险项')
  $('demo').disabled=$('run').disabled=$('save').disabled=$('table').disabled=true
  data=[];urls.forEach(u=>URL.revokeObjectURL(u));urls=[];$('results').replaceChildren()
  const bar=document.querySelector('progress'),prefix=demo?'模拟演示 · 不入库　':'在线分析　'
  bar.max=files.length;bar.value=0
  try{
    for(const file of files){
      const name=file.webkitRelativePath||file.name
      $('status').textContent=prefix+(data.length+1)+' / '+files.length+'　'+name
      const fd=new FormData()
      fd.append('day',day);fd.append('csv',sheet);fd.append('image',file,name)
      fd.append('mode',demo?'demo':'live');codes.forEach(c=>fd.append('code',c))
      let r
      try{
        const res=await fetch('/scan',{method:'POST',headers:{'X-Mine':'1'},body:fd})
        r=res.ok?await res.json():{file:name,error:await res.text()}
      }catch(e){r={file:name,error:String(e)}}
      data.push(r);render(r,file);bar.value=data.length
      if(r.error)break
    }
    $('status').textContent=prefix+data.length+'/'+files.length+' 张 · '+data.flatMap(r=>r.agent2||[]).filter(a=>a.ticket).length+' 单 · '+data.filter(r=>!r.agent1).length+' 张失败'
  }finally{$('demo').disabled=$('run').disabled=$('save').disabled=$('table').disabled=false}
}
function download(name,text){
  const a=make('a','');a.href=URL.createObjectURL(new Blob([text]));a.download=name;a.click()
}
$('save').onclick=()=>download('分析.json',JSON.stringify(data,null,2))
$('table').onclick=()=>{
  const rows=[['文件','模式','日期','风险','等级','内容','证据','姓名','编号','值班','工单','说明']]
  for(const r of data)for(const a of r.agent2?.length?r.agent2:[{}]){
    const t=a.risk||{},p=a.person||{}
    rows.push([r.file,r.demo?'模拟':'在线',r.day,t.code,t.level,t.name,t.evidence,p.name,p.id,p.duty?'是':'',a.ticket,r.error||(!r.agent1?'分析失败':(r.agent1.uncertain?'请复核 ':'')+(a.reason||'未检出'))])
  }
  download('工单.csv','\ufeff'+rows.map(row=>row.map(v=>'"'+String(v??'').replace(/^([\s=+@-])/,"'$1").replaceAll('"','""')+'"').join(',')).join('\r\n'))
}
init()

