import { useRef, useState, useEffect, type ChangeEvent, type PointerEvent } from 'react';
import { Eraser, Upload, PenTool } from 'lucide-react';

interface SignaturePadProps {
  onChange: (value: { dataUrl: string; method: 'drawn' | 'uploaded' } | null) => void;
  existingUrl?: string | null;
}

export function SignaturePad({ onChange, existingUrl }: SignaturePadProps) {
  const [mode, setMode] = useState<'draw' | 'upload'>('draw');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const hasDrawnRef = useRef(false);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#0E3B2E';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }, [mode]);

  const getPoint = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(rect.width, 1);
    const scaleY = canvas.height / Math.max(rect.height, 1);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable on this browser
    }
    const pt = getPoint(e);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x + 0.1, pt.y + 0.1);
    ctx.stroke();
    drawingRef.current = true;
    hasDrawnRef.current = true;
    setHasDrawn(true);
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pt = getPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    hasDrawnRef.current = true;
    if (!hasDrawn) setHasDrawn(true);
  };

  const handlePointerUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas || !hasDrawnRef.current) return;
    const dataUrl = canvas.toDataURL('image/png');
    onChange({ dataUrl, method: 'drawn' });
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    }
    drawingRef.current = false;
    hasDrawnRef.current = false;
    setHasDrawn(false);
    setUploadPreview(null);
    setUploadError(null);
    onChange(null);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/jpg'].includes(file.type)) {
      setUploadError('Please upload a PNG or JPG image.');
      return;
    }
    if (file.size > 580 * 1024) {
      setUploadError('Signature image must be smaller than 580 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || '');
      setUploadPreview(url);
      onChange({ dataUrl: url, method: 'uploaded' });
    };
    reader.onerror = () => {
      setUploadError('Unable to read signature image. Please try another file.');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="inline-flex items-center gap-1 p-1 bg-[#EEF1EE] rounded-lg">
          <button
            type="button"
            onClick={() => {
              setMode('draw');
              handleClear();
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'draw'
                ? 'bg-white text-[#0E3B2E] shadow-xs'
                : 'text-[#54665E] hover:text-[#13221C]'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            Draw Signature
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('upload');
              handleClear();
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              mode === 'upload'
                ? 'bg-white text-[#0E3B2E] shadow-xs'
                : 'text-[#54665E] hover:text-[#13221C]'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            Upload PNG / JPG
          </button>
        </div>

        {(hasDrawn || uploadPreview) && (
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#54665E] hover:text-[#B42318] transition-colors whitespace-nowrap shrink-0"
          >
            <Eraser className="w-3.5 h-3.5" />
            Clear
          </button>
        )}
      </div>

      {mode === 'draw' ? (
        <div className="rounded-lg border border-[#CFD7D2] bg-white overflow-hidden">
          <canvas
            ref={canvasRef}
            width={560}
            height={170}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="w-full h-[160px] touch-none cursor-crosshair block bg-white"
          />
          <div className="px-3 py-1.5 border-t border-[#ECEFED] bg-[#F9FAF9] flex items-center justify-between text-xs text-[#54665E]">
            <span>Sign above using your finger, stylus, or mouse</span>
            {hasDrawn && <span className="font-medium text-[#0E3B2E]">Captured</span>}
          </div>
        </div>
      ) : (
        <label className="block rounded-lg border border-dashed border-[#B7C3BC] bg-white p-5 text-center cursor-pointer hover:border-[#0E3B2E] transition-colors">
          <input
            type="file"
            accept="image/png,image/jpeg"
            onChange={handleFileChange}
            className="sr-only"
          />
          {uploadPreview ? (
            <img
              src={uploadPreview}
              alt="Uploaded handwritten signature preview"
              className="mx-auto max-h-28 object-contain"
            />
          ) : (
            <div className="space-y-1.5">
              <Upload className="w-6 h-6 mx-auto text-[#0E3B2E]" />
              <p className="text-sm font-medium text-[#13221C]">Select PNG or JPG signature image</p>
              <p className="text-xs text-[#54665E]">Maximum file size 580 KB</p>
            </div>
          )}
        </label>
      )}

      {uploadError && <p className="text-xs text-[#B42318] font-medium">{uploadError}</p>}

      {!hasDrawn && !uploadPreview && existingUrl && (
        <div className="pt-1 text-xs text-[#54665E]">
          <span>Current active signature on file:</span>
          <div className="mt-1.5 p-2 rounded-lg border border-[#E2E7E3] bg-white inline-block">
            <img src={existingUrl} alt="Saved signature" className="h-12 object-contain" />
          </div>
        </div>
      )}
    </div>
  );
}
