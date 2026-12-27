import { $, api, askAdminPin, dayTime, esc, modal, onClick, request, toast } from "/static/common.js";

const maxBytes = 5 * 1024 * 1024;

async function encode(file) {
  if (file.type === "application/pdf") {
    if (file.size > maxBytes) throw Error("El PDF supera 5 MB");
    const data = await new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(Error("No se pudo leer el PDF"));
      reader.readAsDataURL(file);
    });
    return {filename:file.name,data};
  }
  const image = await createImageBitmap(file).catch(() => { throw Error("No se pudo leer la imagen. Prueba con JPEG o PNG."); });
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 3000 / Math.max(image.width,image.height));
    canvas.width = Math.max(1, Math.round(image.width*scale));
    canvas.height = Math.max(1, Math.round(image.height*scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    for (const quality of [.93,.86,.78]) {
      const data = canvas.toDataURL("image/jpeg",quality);
      if (data.length * .75 <= maxBytes) return { filename:file.name.replace(/\.[^.]*$/,"")+".jpg",data };
    }
    throw Error("La foto supera 5 MB. Vuelve a tomarla.");
  } finally { image.close(); }
}

export const picker = `<fieldset class="doc-picker"><legend>Facturas, recibos y documentos</legend>
  <label class="dbtn">Tomar foto<input type="file" accept="image/*" capture="environment" hidden></label>
  <label class="dbtn">Adjuntar archivos<input type="file" accept="image/*,application/pdf" multiple hidden></label>
  <p>Fotos y PDF · hasta 5 MB por archivo. Puedes añadir más después. ${window.llaveDemo ? "Demo temporal con espacio limitado. Usa archivos ficticios pequeños." : ""}</p>
  <div data-pending aria-live="polite"></div></fieldset>`;

export function bindPicker(el) {
  const pending = [];
  const list = $("[data-pending]",el);
  function draw() {
    list.innerHTML = pending.map((file,i) => `<div class="doc-row"><span>${esc(file.name)}</span><button type="button" class="btn ghost" data-drop="${i}">Quitar</button></div>`).join("");
  }
  list.onclick = event => {
    if (event.target.dataset.drop == null) return;
    pending.splice(+event.target.dataset.drop,1);
    draw();
  };
  el.querySelectorAll(".doc-picker input").forEach(input => {
    input.onchange = () => { pending.push(...input.files); input.value = ""; draw(); };
  });
  return async id => {
    const field = $(".doc-picker",el);
    field.disabled = true;
    try {
      while (pending.length) {
        await api("POST",`/expenses/${id}/files`,await encode(pending[0]));
        pending.shift();
        draw();
      }
    } finally { field.disabled = false; }
  };
}

async function download(id, preview) {
  const response = await request("/api/expense-files/"+id);
  if (!response.ok) throw Error("No se pudo descargar el documento");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  if (preview && blob.type.startsWith("image/")) {
    modal(`<img class="doc-preview" src="${url}" alt="Documento de gasto"><button class="btn" data-close>Cerrar</button>`,
      { onClose: () => URL.revokeObjectURL(url) });
  } else {
    const link = document.createElement("a");
    link.href = url;
    link.download = "documento-" + id + "." + blob.type.split("/")[1];
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),60000);
  }
}

export async function documents(id, reload) {
  const { el,close } = modal(`<h3>Documentos · Gasto #${id}</h3><div data-archive></div>${picker}
    <p role="alert"></p><div class="actions"><button class="btn" data-close>Cerrar</button>
    <button class="btn go" data-upload>Guardar adjuntos</button></div>`, {onClose:reload});
  const upload = bindPicker(el);
  async function draw() {
    const {files} = await api("GET",`/expenses/${id}/files`);
    $("[data-archive]",el).innerHTML = files.map(f=>`<div class="doc-row">
      <span><b>${esc(f.filename)}</b><br>${dayTime(f.created_at)} · ${esc(f.author)} · ${Math.ceil(f.bytes/1024)} KB</span>
      ${f.mime.startsWith("image/") ? `<button class="btn" data-preview="${f.id}">Ver</button>` : ""}
      <button class="btn" data-download="${f.id}">Descargar</button>
      <button class="btn danger" data-remove-file="${f.id}">Eliminar</button></div>`).join("") || "Sin documentos";
  }
  onClick(el,{
    "[data-preview]": b=>download(+b.dataset.preview,true),
    "[data-download]": b=>download(+b.dataset.download,false),
    "[data-remove-file]": async b=>{
      const pin = await askAdminPin("Eliminar documento del gasto #" + id);
      if (!pin) return;
      await api("POST",`/expense-files/${b.dataset.removeFile}/delete`,{pin});
      await draw();
      toast("Documento eliminado");
    },
    "[data-upload]": async b=>{
      b.disabled = true;
      try { await upload(id); close(); toast("Documentos guardados"); }
      catch (e) { $('[role="alert"]',el).textContent = e.message; await draw(); }
      finally { b.disabled = false; }
    },
  });
  await draw();
}
