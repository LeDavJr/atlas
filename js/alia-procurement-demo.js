/* Alia Approvisionnement — fournisseur fictif, aucune commande réelle possible. */
(function(){
  "use strict";
  const $=id=>document.getElementById(id);
  const STORE_KEY="atlasAliaProcurementDemoV1";
  const CATALOG=[
    ["Fournisseur Démo · Coca-Cola 33 cl","Boissons",0.79,"canette","Coca-Cola"],
    ["Fournisseur Démo · Orangina 25 cl","Boissons",0.82,"bouteille","Orangina"],
    ["Fournisseur Démo · Eau minérale 1 L","Boissons",0.48,"bouteille","Eau minérale"],
    ["Fournisseur Démo · Jus d'orange 1 L","Boissons",1.95,"brique","Jus d'orange"],
    ["Fournisseur Démo · Sirop grenadine 1 L","Boissons",4.25,"bouteille","Sirop grenadine"],
    ["Fournisseur Démo · Café grains 1 kg","Épicerie",12.90,"paquet","Café"],
    ["Fournisseur Démo · Sucre morceaux 1 kg","Épicerie",2.10,"paquet","Sucre"],
    ["Fournisseur Démo · Farine T55 1 kg","Épicerie",1.12,"sac","Farine"],
    ["Fournisseur Démo · Riz long 5 kg","Épicerie",8.90,"sac","Riz"],
    ["Fournisseur Démo · Pâtes penne 5 kg","Épicerie",7.80,"sac","Pâtes"],
    ["Fournisseur Démo · Huile de tournesol 5 L","Épicerie",9.75,"bidon","Huile"],
    ["Fournisseur Démo · Tomates concassées 2,5 kg","Épicerie",4.60,"boîte","Tomates"],
    ["Fournisseur Démo · Crème liquide 1 L","Frais",3.45,"brique","Crème"],
    ["Fournisseur Démo · Beurre doux 1 kg","Frais",8.20,"plaquette","Beurre"],
    ["Fournisseur Démo · Emmental râpé 1 kg","Frais",7.95,"sachet","Emmental"],
    ["Fournisseur Démo · Œufs plein air x30","Frais",7.50,"boîte","Œufs"],
    ["Fournisseur Démo · Filet de poulet 2 kg","Viandes",18.90,"colis","Poulet"],
    ["Fournisseur Démo · Steak haché x20","Viandes",29.90,"colis","Steak haché"],
    ["Fournisseur Démo · Frites surgelées 2,5 kg","Surgelés",5.40,"sachet","Frites"],
    ["Fournisseur Démo · Glace vanille 2,5 L","Surgelés",8.60,"bac","Glace vanille"],
    ["Fournisseur Démo · Salade sucrine x12","Fruits & légumes",5.20,"colis","Salade"],
    ["Fournisseur Démo · Tomates rondes 3 kg","Fruits & légumes",6.90,"colis","Tomates"],
    ["Fournisseur Démo · Pommes de terre 10 kg","Fruits & légumes",8.40,"filet","Pommes de terre"],
    ["Fournisseur Démo · Citrons x10","Fruits & légumes",3.80,"filet","Citron"],
    ["Fournisseur Démo · Pain burger x24","Boulangerie",7.20,"colis","Pain burger"]
  ].map((x,i)=>({id:"demo-"+(i+1),name:x[0],category:x[1],price:x[2],unit:x[3],match:x[4]}));
  let cart=[],drafts=[];
  const money=n=>new Intl.NumberFormat("fr-FR",{style:"currency",currency:"EUR"}).format(Number(n)||0);
  const safe=(s)=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  function load(){try{const v=JSON.parse(localStorage.getItem(STORE_KEY)||"{}");cart=Array.isArray(v.cart)?v.cart:[];drafts=Array.isArray(v.drafts)?v.drafts:[];}catch(e){cart=[];drafts=[];}}
  function persist(){localStorage.setItem(STORE_KEY,JSON.stringify({cart,drafts,updatedAt:new Date().toISOString()}));}
  function stockPayload(){try{return JSON.parse(localStorage.getItem("atlasDataV1")||"{}");}catch(e){return {};}}
  function renderCatalog(){
    const query=($("aliaSupplierSearch")?.value||"").trim().toLocaleLowerCase("fr-FR");
    const items=CATALOG.filter(p=>(p.name+" "+p.category).toLocaleLowerCase("fr-FR").includes(query));
    $("aliaCatalogCount").textContent=items.length+" produits";
    $("aliaSupplierCatalog").innerHTML=items.map(p=>'<article class="alia-supplier-product"><strong>'+safe(p.name)+'</strong><small>'+safe(p.category)+' · Prix fictif / '+safe(p.unit)+'</small><div class="alia-supplier-product-footer"><b>'+money(p.price)+'</b><button type="button" data-add="'+p.id+'">＋ Ajouter</button></div></article>').join("")||'<p class="alia-cart-empty">Aucun produit trouvé.</p>';
  }
  function renderCart(){
    $("aliaOrderCount").textContent=cart.length+" article"+(cart.length>1?"s":"");
    $("aliaProcurementCart").innerHTML=cart.length?cart.map((line,i)=>'<div class="alia-cart-line"><div><strong>'+safe(line.name)+'</strong><small>'+money(line.price)+' / '+safe(line.unit)+'</small></div><input type="number" min="1" max="999" step="1" value="'+line.quantity+'" data-qty="'+i+'" aria-label="Quantité"><b>'+money(line.price*line.quantity)+'</b><button class="alia-cart-remove" type="button" data-remove="'+i+'" aria-label="Retirer">×</button></div>').join(""):'<div class="alia-cart-empty">Ton panier de démonstration est vide.<br>Ajoute des produits du catalogue ou importe des besoins depuis les stocks.</div>';
    $("aliaProcurementTotal").textContent=money(cart.reduce((sum,x)=>sum+x.price*x.quantity,0));
    persist();
  }
  function renderDrafts(){
    $("aliaProcurementDrafts").innerHTML=drafts.length?drafts.slice().reverse().map(d=>'<div class="alia-draft-row"><div><strong>'+safe(d.name)+'</strong><small>'+new Date(d.createdAt).toLocaleString("fr-FR")+' · '+d.items.length+' articles · '+money(d.total)+'</small><span class="alia-draft-status">'+safe(d.status)+'</span></div><div class="alia-draft-actions"><button type="button" data-draft-pdf="'+d.id+'">Télécharger PDF</button><button type="button" data-draft-load="'+d.id+'">Recharger</button><button type="button" data-draft-refuse="'+d.id+'">Refuser</button></div></div>').join(""):'<p class="alia-cart-empty">Aucun bon de commande préparé pour le moment.</p>';
  }
  function addProduct(id){const p=CATALOG.find(x=>x.id===id);if(!p)return;const found=cart.find(x=>x.catalogId===id);if(found)found.quantity++;else cart.push({...p,quantity:1});renderCart();}
  function importLowStock(){
    const state=stockPayload(),products=Array.isArray(state.stockProducts)?state.stockProducts:[];
    let added=0,unmatched=0;
    products.forEach(p=>{
      const quantity=Number(p.quantity);if(!Number.isFinite(quantity)||quantity>5)return;
      const name=String(p.name||"").trim().toLocaleLowerCase("fr-FR");if(!name)return;
      const match=CATALOG.find(item=>name.includes(item.match.toLocaleLowerCase("fr-FR"))||item.match.toLocaleLowerCase("fr-FR").includes(name));
      if(!match){unmatched++;return;}
      if(!cart.some(x=>x.catalogId===match.id)){cart.push({...match,quantity:Math.max(1,10-Math.max(0,quantity)),atlasStockName:p.name,atlasStockQuantity:quantity});added++;}
    });
    renderCart();
    alert(added+" référence(s) ajoutée(s) au panier démo à partir des stocks faibles (seuil de démonstration : 5 unités, cible : 10)."+(unmatched?" "+unmatched+" produit(s) sans correspondance fournisseur ont été ignorés.":"")+" Vérifie chaque quantité : ce calcul est une simulation, pas une prévision de consommation.");
  }
  function pdf(doc){
    if(!window.jspdf?.jsPDF){alert("Le générateur PDF n'est pas chargé.");return;}
    const pdfDoc=new window.jspdf.jsPDF();let y=20;
    pdfDoc.setFontSize(18);pdfDoc.text("BON DE COMMANDE — FOURNISSEUR DÉMO",14,y);y+=10;
    pdfDoc.setFontSize(10);pdfDoc.text("Document de simulation · Non transmis · Sans valeur de commande",14,y);y+=8;
    pdfDoc.text("Référence : "+doc.id,14,y);y+=6;pdfDoc.text("Date : "+new Date(doc.createdAt).toLocaleString("fr-FR"),14,y);y+=12;
    pdfDoc.setFont("helvetica","bold");pdfDoc.text("Produit",14,y);pdfDoc.text("Qté",125,y);pdfDoc.text("Prix unit.",145,y);pdfDoc.text("Total",175,y);y+=7;pdfDoc.setFont("helvetica","normal");
    doc.items.forEach(item=>{if(y>275){pdfDoc.addPage();y=20;}pdfDoc.text(String(item.name).slice(0,62),14,y);pdfDoc.text(String(item.quantity),125,y);pdfDoc.text(money(item.price),145,y);pdfDoc.text(money(item.price*item.quantity),175,y);y+=7;});
    y+=5;pdfDoc.setFont(undefined,"bold");pdfDoc.text("TOTAL ESTIMÉ : "+money(doc.total),14,y);y+=12;pdfDoc.setFont(undefined,"normal");pdfDoc.setFontSize(9);pdfDoc.text("Aucune commande réelle n'a été passée. Aucun fournisseur n'a été contacté.",14,y);
    pdfDoc.save("alia-bon-demo-"+doc.id+".pdf");
  }
  function generate(){
    if(!cart.length){alert("Ajoute au moins un produit avant de générer le PDF.");return;}
    const items=cart.map(x=>({...x}));if(items.some(x=>!Number.isInteger(Number(x.quantity))||Number(x.quantity)<1)){alert("Vérifie les quantités.");return;}
    const doc={id:"DEMO-"+Date.now().toString(36).toUpperCase(),name:"Bon démo "+new Date().toLocaleDateString("fr-FR"),createdAt:new Date().toISOString(),items,total:items.reduce((s,x)=>s+x.price*x.quantity,0),status:"Préparé — non envoyé"};
    drafts.push(doc);persist();renderDrafts();pdf(doc);
  }
  function init(){
    if(!$("aliaProcurement"))return;load();renderCatalog();renderCart();renderDrafts();
    $("aliaSupplierSearch").addEventListener("input",renderCatalog);
    $("aliaSupplierCatalog").addEventListener("click",e=>{const b=e.target.closest("[data-add]");if(b)addProduct(b.dataset.add);});
    $("aliaProcurementCart").addEventListener("change",e=>{const i=Number(e.target.dataset.qty);if(!Number.isInteger(i)||!cart[i])return;cart[i].quantity=Math.max(1,Math.min(999,Math.floor(Number(e.target.value)||1)));renderCart();});
    $("aliaProcurementCart").addEventListener("click",e=>{const b=e.target.closest("[data-remove]");if(b){cart.splice(Number(b.dataset.remove),1);renderCart();}});
    $("aliaRefreshStock").addEventListener("click",importLowStock);
    $("aliaClearCart").addEventListener("click",()=>{cart=[];renderCart();});
    $("aliaGenerateOrderPdf").addEventListener("click",generate);
    $("aliaProcurementDrafts").addEventListener("click",e=>{
      const pdfButton=e.target.closest("[data-draft-pdf]");if(pdfButton){const d=drafts.find(x=>x.id===pdfButton.dataset.draftPdf);if(d)pdf(d);return;}
      const loadButton=e.target.closest("[data-draft-load]");if(loadButton){const d=drafts.find(x=>x.id===loadButton.dataset.draftLoad);if(d){cart=d.items.map(x=>({...x}));renderCart();}return;}
      const refuse=e.target.closest("[data-draft-refuse]");if(refuse){const d=drafts.find(x=>x.id===refuse.dataset.draftRefuse);if(d){d.status="Refusé — simulation";persist();renderDrafts();}}
    });
  }
  document.addEventListener("DOMContentLoaded",init);
})();
