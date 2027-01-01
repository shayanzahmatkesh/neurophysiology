
import {Chess} from "./vendor/chess.mjs";
import {Game as Engine} from "./vendor/js-chess-engine.mjs";
import {Chessboard, INPUT_EVENT_TYPE, COLOR} from "./vendor/cm-chessboard/src/Chessboard.js";
import {Markers, MARKER_TYPE} from "./vendor/cm-chessboard/src/extensions/markers/Markers.js";
import {PromotionDialog, PROMOTION_DIALOG_RESULT_TYPE} from "./vendor/cm-chessboard/src/extensions/promotion-dialog/PromotionDialog.js";

const $=s=>document.querySelector(s);
let mode="ai", level=2, humanColor="w", gameGen=0;
let chess=new Chess(), engine=new Engine(), board=null, thinking=false;

function status(msg){ $("#status").textContent=msg; }
function faNum(n){ return String(n).replace(/\d/g,d=>"۰۱۲۳۴۵۶۷۸۹"[d]); }
function renderMoves(){
  const h=chess.history(); let out="";
  for(let i=0;i<h.length;i+=2) out+=`${i/2+1}. ${h[i]} ${h[i+1]||""}  `;
  $("#moves").textContent=out||"—"; $("#moves").scrollTop=1e6;
}
function syncBoard(){ board.setPosition(chess.fen(), true); renderMoves(); }
function gameOverCheck(){
  if(chess.isCheckmate()){
    const winner=chess.turn()==="w"?"سیاه":"سفید";
    status(`کیش و مات! ${winner} برنده شد. 🏆`);
    $("#winTitle").textContent="کیش و مات!";
    $("#winText").textContent=`${winner} برندهٔ بازی شد.`;
    $("#winBox").classList.add("show"); return true;
  }
  if(chess.isDraw()||chess.isStalemate()||chess.isThreefoldRepetition()||chess.isInsufficientMaterial()){
    status("بازی مساوی شد. 🤝");
    $("#winTitle").textContent="مساوی!"; $("#winText").textContent="بازی بدون برنده به پایان رسید.";
    $("#winBox").classList.add("show"); return true;
  }
  return false;
}
function turnStatus(){
  if(gameOverCheck()) return;
  const side=chess.turn()==="w"?"سفید":"سیاه";
  const check=chess.inCheck()?" — کیش!":"";
  if(mode==="ai") status(chess.turn()===humanColor?`نوبت شماست (${side})${check}`:`کامپیوتر در حال فکر کردن است…${check}`);
  else status(`نوبت ${side} است${check}`);
}
function applyMove(from,to,promotion){
  const mv=chess.move({from,to,promotion});
  if(!mv) return null;
  try{ engine.move(from.toUpperCase(),to.toUpperCase()); }catch(e){ /* promotion etc: resync below */ }
  if(engine.exportFEN().split(" ")[0]!==chess.fen().split(" ")[0]) engine=new Engine(chess.fen());
  return mv;
}
function aiTurn(){
  if(mode!=="ai"||chess.isGameOver()||chess.turn()===humanColor) return;
  thinking=true; turnStatus();
  const gen=gameGen;
  setTimeout(()=>{
    if(gen!==gameGen||mode!=="ai"||chess.isGameOver()||chess.turn()===humanColor){ thinking=false; return; }
    try{
      const res=engine.aiMove(level);
      const from=Object.keys(res)[0].toLowerCase(), to=res[Object.keys(res)[0]].toLowerCase();
      let promo=undefined;
      const piece=chess.get(from);
      if(piece&&piece.type==="p"&&(to[1]==="8"||to[1]==="1")) promo="q";
      const mv=chess.move({from,to,promotion:promo});
      if(!mv) throw new Error("engine move illegal "+from+to);
      if(engine.exportFEN().split(" ")[0]!==chess.fen().split(" ")[0]) engine=new Engine(chess.fen());
    }catch(e){ engine=new Engine(chess.fen()); const ms=chess.moves({verbose:true}); const m=ms[Math.floor(Math.random()*ms.length)]; if(m) chess.move(m); }
    thinking=false; syncBoard(); turnStatus();
  },350);
}
function onInput(event){
  if(thinking) return false;
  if(mode==="ai"&&chess.turn()!==humanColor) return false;
  if(event.type===INPUT_EVENT_TYPE.moveInputStarted){
    const moves=chess.moves({square:event.squareFrom,verbose:true});
    if(!moves.length) return false;
    board.removeMarkers(MARKER_TYPE.dot); board.removeMarkers(MARKER_TYPE.frame);
    board.addMarker(MARKER_TYPE.frame,event.squareFrom);
    moves.forEach(m=>board.addMarker(MARKER_TYPE.dot,m.to));
    return true;
  }
  if(event.type===INPUT_EVENT_TYPE.validateMoveInput){
    const moves=chess.moves({square:event.squareFrom,verbose:true});
    const cand=moves.filter(m=>m.to===event.squareTo);
    if(!cand.length) return false;
    board.removeMarkers(MARKER_TYPE.dot); board.removeMarkers(MARKER_TYPE.frame);
    if(cand.some(m=>m.promotion)){
      board.showPromotionDialog(event.squareTo, chess.turn()==="w"?COLOR.white:COLOR.black, result=>{
        if(result.type===PROMOTION_DIALOG_RESULT_TYPE.pieceSelected){
          applyMove(event.squareFrom,event.squareTo,result.piece.charAt(1));
          syncBoard(); turnStatus(); aiTurn();
        } else syncBoard();
      });
      return true; // piece visually stays; dialog decides
    }
    applyMove(event.squareFrom,event.squareTo);
    setTimeout(()=>{ syncBoard(); turnStatus(); aiTurn(); },0);
    return true;
  }
  if(event.type===INPUT_EVENT_TYPE.moveInputCanceled){
    board.removeMarkers(MARKER_TYPE.dot); board.removeMarkers(MARKER_TYPE.frame);
  }
  return true;
}
function newGame(){
  gameGen++;
  chess=new Chess(); engine=new Engine(); thinking=false;
  $("#winBox").classList.remove("show");
  if(board) board.destroy();
  board=new Chessboard($("#board"),{
    position:chess.fen(),
    orientation:(mode==="ai"&&humanColor==="b")?COLOR.black:COLOR.white,
    assetsUrl:"vendor/cm-chessboard/assets/",
    style:{pieces:{file:"pieces/staunty.svg"},showCoordinates:true,borderType:"thin"},
    extensions:[{class:Markers,props:{autoMarkers:null}},{class:PromotionDialog,props:{language:"en"}}]
  });
  board.enableMoveInput(onInput);
  renderMoves(); turnStatus(); aiTurn();
}
function seg(id,attr,cb){
  $(id).addEventListener("click",e=>{
    const b=e.target.closest("button"); if(!b) return;
    [...$(id).children].forEach(x=>x.classList.toggle("active",x===b));
    cb(b.dataset[attr]);
  });
}
seg("#modeSeg","mode",v=>{mode=v;$("#aiOpts").style.display=v==="ai"?"":"none";newGame();});
seg("#levelSeg","level",v=>{level=+v;});
seg("#colorSeg","color",v=>{humanColor=v;newGame();});
$("#newBtn").onclick=newGame; $("#winNew").onclick=newGame;
$("#winClose").onclick=()=>$("#winBox").classList.remove("show");
$("#flipBtn").onclick=()=>board.setOrientation(board.getOrientation()===COLOR.white?COLOR.black:COLOR.white,true);
$("#undoBtn").onclick=()=>{
  if(thinking) return;
  chess.undo(); if(mode==="ai"&&chess.turn()!==humanColor) chess.undo();
  engine=new Engine(chess.fen()); $("#winBox").classList.remove("show");
  syncBoard(); turnStatus();
};
newGame();
window.__chess={get chess(){return chess},applyMove,aiTurn,newGame};
