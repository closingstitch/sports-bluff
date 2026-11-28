(function(root){
const factors={form:65,players:55,injuries:50,history:30,venue:45,tactics:35,fatigue:25,conditions:20};
function predict({ratingA=1500,ratingB=1500,adjustments={},draw=0}={}){let delta=Number(ratingA)-Number(ratingB),used=0;const contributions={};for(const [k,w] of Object.entries(factors)){if(adjustments[k]===undefined||adjustments[k]==='')continue;const v=Number(adjustments[k]);if(!Number.isFinite(v)||Math.abs(v)>2)throw Error('Factor must be between -2 and 2');contributions[k]=v*w;delta+=v*w;used++}if(!Number.isFinite(delta)||!Number.isFinite(draw)||draw<0||draw>=1)throw Error('Invalid inputs');const coverage=used/8;const effective=delta*(0.5+0.5*coverage);const p=1/(1+10**(-effective/400));return {a:p*(1-draw),b:(1-p)*(1-draw),draw,coverage,delta,effective,contributions,winner:p===0.5?'tie':p>0.5?'A':'B'};}
root.SportsBluffPrediction={predict,factors};if(typeof module!=='undefined')module.exports=root.SportsBluffPrediction;
})(globalThis);
