/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import { GoogleGenAI, Type } from "@google/genai";
import { 
  Upload, 
  Image as ImageIcon, 
  Type as TypeIcon, 
  Copy, 
  Check, 
  Loader2, 
  X,
  FileText,
  AlertCircle,
  History,
  Trash2,
  ChevronRight,
  Clock,
  Languages,
  ChevronDown,
  Download,
  RotateCw,
  Crop as CropIcon,
  Camera,
  Sliders
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import ReactCrop, { type Crop, centerCrop, makeAspectCrop, PixelCrop } from 'react-image-crop';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import * as pdfjsLib from 'pdfjs-dist';

// Set worker source for PDF.js
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/5.5.207/pdf.worker.min.js`;

// Initialize Gemini API
const genAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || '' });

interface Highlight {
  text: string;
  box_2d: [number, number, number, number]; // [ymin, xmin, ymax, xmax]
  pageIndex?: number;
}

interface QueueItem {
  id: string;
  name: string;
  preview: string;
  pdfData: string | null;
  fileType: 'image' | 'pdf';
  status: 'pending' | 'processing' | 'completed' | 'error';
  extractedText?: string;
  highlights?: Highlight[];
  error?: string;
}

interface HistoryItem {
  id: string;
  text: string;
  timestamp: number;
  imagePreview?: string;
  pdfData?: string;
  fileType?: 'image' | 'pdf';
  language?: string;
  highlights?: Highlight[];
}

const LANGUAGES = [
  { code: 'auto', name: 'Auto-detect' },
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'ar', name: 'Arabic' },
  { code: 'hi', name: 'Hindi' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ru', name: 'Russian' },
];

const HighlightOverlay = ({ highlights }: { highlights: Highlight[] }) => {
  if (!highlights || highlights.length === 0) return null;

  return (
    <div className="absolute inset-0 pointer-events-none">
      {highlights.map((h, i) => {
        const [ymin, xmin, ymax, xmax] = h.box_2d;
        // Only show highlights for the first page if it's a multi-page document
        // since our preview only shows the first page currently
        if (h.pageIndex !== undefined && h.pageIndex !== 0) return null;
        
        return (
          <motion.div
            key={i}
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.25 }}
            className="absolute bg-emerald-500 border border-emerald-600 rounded-[1px]"
            style={{
              top: `${ymin / 10}%`,
              left: `${xmin / 10}%`,
              width: `${(xmax - xmin) / 10}%`,
              height: `${(ymax - ymin) / 10}%`,
            }}
          />
        );
      })}
    </div>
  );
};

export default function App() {
  const [image, setImage] = useState<string | null>(null);
  const [pdfData, setPdfData] = useState<string | null>(null);
  const [fileType, setFileType] = useState<'image' | 'pdf' | null>(null);
  const [isExtracting, setIsExtracting] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [isDownloading, setIsDownloading] = useState(false);
  const [extractedText, setExtractedText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [currentHistoryId, setCurrentHistoryId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [selectedLanguage, setSelectedLanguage] = useState('auto');
  const [confidenceThreshold, setConfidenceThreshold] = useState(50);
  const [isEditing, setIsEditing] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [isBatchProcessing, setIsBatchProcessing] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [crop, setCrop] = useState<Crop>();
  const [rotation, setRotation] = useState(0);
  const [completedCrop, setCompletedCrop] = useState<PixelCrop>();
  const imgRef = useRef<HTMLImageElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  // Load history from localStorage with migration
  useEffect(() => {
    const oldHistory = localStorage.getItem('visiontext_history');
    const newHistory = localStorage.getItem('realpublicschool_history');
    
    if (oldHistory && !newHistory) {
      // Migrate old history to new key
      localStorage.setItem('realpublicschool_history', oldHistory);
      localStorage.removeItem('visiontext_history');
      try {
        setHistory(JSON.parse(oldHistory));
      } catch (e) {
        console.error('Failed to parse migrated history', e);
      }
    } else if (newHistory) {
      try {
        setHistory(JSON.parse(newHistory));
      } catch (e) {
        console.error('Failed to parse history', e);
      }
    }

    // Request camera permission on mount
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ video: true })
        .then(stream => {
          stream.getTracks().forEach(track => track.stop());
        })
        .catch(err => console.log("Camera permission not granted on load:", err));
    }
  }, []);

  // Save history to localStorage
  useEffect(() => {
    if (history.length > 0) {
      localStorage.setItem('realpublicschool_history', JSON.stringify(history));
    }
  }, [history]);

  // Auto-save edits to history
  useEffect(() => {
    if (currentHistoryId && extractedText) {
      setHistory(prev => prev.map(item => 
        item.id === currentHistoryId ? { ...item, text: extractedText } : item
      ));
    }
  }, [extractedText, currentHistoryId]);

  const startCamera = async () => {
    setIsCameraOpen(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch (err) {
      setError("Could not access camera. Please ensure you have granted permission.");
      setIsCameraOpen(false);
    }
  };

  const stopCamera = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach(track => track.stop());
      videoRef.current.srcObject = null;
    }
    setIsCameraOpen(false);
  };

  const capturePhoto = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg');
        setImage(dataUrl);
        setFileType('image');
        stopCamera();
      }
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      (Array.from(files) as File[]).forEach(file => processFile(file));
    }
  };

  const processFile = async (file: File) => {
    // Check file type
    const isImage = file.type.startsWith('image/');
    const isPdf = file.type === 'application/pdf';

    if (!isImage && !isPdf) {
      setError('Invalid file type. Please upload an image (PNG, JPG, WebP) or a PDF.');
      return;
    }

    // Check file size (limit to 10MB)
    const MAX_SIZE = 10 * 1024 * 1024; // 10MB
    if (file.size > MAX_SIZE) {
      setError('File is too large. Please upload a file smaller than 10MB.');
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      setError('Failed to read the file. Please try again.');
    };

    reader.onload = async (e) => {
      const result = e.target?.result as string;
      let preview = result;
      let pdfDataResult = null;

      if (isPdf) {
        pdfDataResult = result;
        // Generate preview for PDF
        try {
          const loadingTask = pdfjsLib.getDocument(result);
          const pdf = await loadingTask.promise;
          const page = await pdf.getPage(1);
          const viewport = page.getViewport({ scale: 1.5 });
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          canvas.height = viewport.height;
          canvas.width = viewport.width;

          if (context) {
            // @ts-ignore
            await page.render({ canvasContext: context, viewport }).promise;
            preview = canvas.toDataURL();
          }
        } catch (err) {
          console.error('PDF preview error:', err);
        }
      }

      const newQueueItem: QueueItem = {
        id: crypto.randomUUID(),
        name: file.name,
        preview: preview,
        pdfData: pdfDataResult,
        fileType: isImage ? 'image' : 'pdf',
        status: 'pending'
      };

      setQueue(prev => {
        const newQueue = [...prev, newQueueItem];
        // If it's the first item, set it as the active one
        if (prev.length === 0) {
          setImage(preview);
          setPdfData(pdfDataResult);
          setFileType(isImage ? 'image' : 'pdf');
          setExtractedText(null);
          setHighlights([]);
        }
        return newQueue;
      });
    };
    reader.readAsDataURL(file);
  };

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      (Array.from(files) as File[]).forEach(file => processFile(file));
    }
  };

  const onImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const { width, height } = e.currentTarget;
    const initialCrop = centerCrop(
      makeAspectCrop(
        {
          unit: '%',
          width: 90,
        },
        1,
        width,
        height
      ),
      width,
      height
    );
    setCrop(initialCrop);
  };

  const getCroppedImg = (image: HTMLImageElement, crop: PixelCrop, rotation: number): Promise<string> => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    if (!ctx) {
      throw new Error('No 2d context');
    }

    const scaleX = image.naturalWidth / image.width;
    const scaleY = image.naturalHeight / image.height;
    const pixelRatio = window.devicePixelRatio;

    canvas.width = Math.floor(crop.width * scaleX * pixelRatio);
    canvas.height = Math.floor(crop.height * scaleY * pixelRatio);

    ctx.scale(pixelRatio, pixelRatio);
    ctx.imageSmoothingQuality = 'high';

    const centerX = image.naturalWidth / 2;
    const centerY = image.naturalHeight / 2;

    ctx.save();

    // Move canvas context to the center of the crop area
    ctx.translate(canvas.width / (2 * pixelRatio), canvas.height / (2 * pixelRatio));
    // Apply rotation
    ctx.rotate((rotation * Math.PI) / 180);
    // Move back to the top left of the image
    ctx.translate(-centerX * scaleX, -centerY * scaleY);

    ctx.drawImage(
      image,
      0,
      0,
      image.naturalWidth,
      image.naturalHeight,
      0,
      0,
      image.naturalWidth * scaleX,
      image.naturalHeight * scaleY
    );

    ctx.restore();

    return new Promise((resolve) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          resolve(image.src);
          return;
        }
        const reader = new FileReader();
        reader.readAsDataURL(blob);
        reader.onloadend = () => {
          resolve(reader.result as string);
        };
      }, 'image/jpeg');
    });
  };

  const applyEdit = async () => {
    if (imgRef.current && completedCrop) {
      const croppedImageUrl = await getCroppedImg(imgRef.current, completedCrop, rotation);
      setImage(croppedImageUrl);
      setIsEditing(false);
      setRotation(0);
      setCrop(undefined);
    } else if (rotation !== 0 && imgRef.current) {
      // Handle rotation only if no crop
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const image = imgRef.current;
      const angle = (rotation * Math.PI) / 180;
      
      // Calculate new canvas size to fit rotated image
      const sin = Math.abs(Math.sin(angle));
      const cos = Math.abs(Math.cos(angle));
      const width = image.naturalWidth * cos + image.naturalHeight * sin;
      const height = image.naturalWidth * sin + image.naturalHeight * cos;

      canvas.width = width;
      canvas.height = height;

      ctx.translate(width / 2, height / 2);
      ctx.rotate(angle);
      ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);

      setImage(canvas.toDataURL('image/jpeg'));
      setIsEditing(false);
      setRotation(0);
    } else {
      setIsEditing(false);
    }
  };

  const removeFromQueue = (id: string) => {
    setQueue(prev => {
      const newQueue = prev.filter(item => item.id !== id);
      if (newQueue.length === 0) {
        reset();
      } else if (image === prev.find(i => i.id === id)?.preview) {
        // If we removed the active item, select the first one
        selectQueueItem(newQueue[0]);
      }
      return newQueue;
    });
  };

  const selectQueueItem = (item: QueueItem) => {
    setImage(item.preview);
    setPdfData(item.pdfData);
    setFileType(item.fileType);
    setExtractedText(item.extractedText || null);
    setHighlights(item.highlights || []);
    setError(item.error || null);
  };

  const performExtraction = async (img: string | null, pdf: string | null, type: 'image' | 'pdf' | null) => {
    if (!img && !pdf) throw new Error('No data to process.');
    
    let parts: any[] = [];
    const langName = LANGUAGES.find(l => l.code === selectedLanguage)?.name || 'Auto-detect';
    const languageInstruction = selectedLanguage === 'auto' 
      ? "Detect the language automatically and extract all text."
      : `The text is in ${langName}. Please extract it accurately.`;

    const thresholdInstruction = confidenceThreshold > 75
      ? "Be extremely strict. Only extract text you are 100% certain about. If a character or word is even slightly blurry or ambiguous, omit it."
      : confidenceThreshold > 50
      ? "Be precise. Only extract text you are highly confident about. Mark ambiguous parts with [?]."
      : confidenceThreshold > 25
      ? "Extract all visible text. Try to resolve slightly ambiguous characters based on context."
      : "Extract everything possible. Even if text is very blurry, faint, or handwritten, make your best guess for every single character. Do not omit anything.";

    const prompt = type === 'pdf' 
      ? `Extract all text from this multi-page document. ${languageInstruction} ${thresholdInstruction}
         Return the result in JSON format with the following structure:
         {
           "fullText": "The complete extracted text in Markdown format, maintaining structure and formatting. Prefix text from each page with '--- Page X ---'.",
           "highlights": [
             {
               "text": "A specific phrase or block of text",
               "box_2d": [ymin, xmin, ymax, xmax],
               "pageIndex": 0
             }
           ]
         }
         Coordinates [ymin, xmin, ymax, xmax] should be normalized to 1000. pageIndex is 0-based index of the image provided.`
      : `Extract all text from this image. ${languageInstruction} ${thresholdInstruction}
         Return the result in JSON format with the following structure:
         {
           "fullText": "The complete extracted text in Markdown format, maintaining structure and formatting.",
           "highlights": [
             {
               "text": "A specific phrase or block of text",
               "box_2d": [ymin, xmin, ymax, xmax]
             }
           ]
         }
         Coordinates [ymin, xmin, ymax, xmax] should be normalized to 1000.`;

    parts.push({ text: prompt });

    if (type === 'pdf' && pdf) {
      const loadingTask = pdfjsLib.getDocument(pdf);
      const pdfDoc = await loadingTask.promise;
      const numPages = Math.min(pdfDoc.numPages, 20);
      
      for (let i = 1; i <= numPages; i++) {
        const page = await pdfDoc.getPage(i);
        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        
        if (context) {
          // @ts-ignore
          await page.render({ canvasContext: context, viewport }).promise;
          const pageBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
          parts.push({
            inlineData: {
              data: pageBase64,
              mimeType: 'image/jpeg'
            }
          });
        }
      }
    } else if (img) {
      parts.push({
        inlineData: {
          data: img.split(',')[1],
          mimeType: img.split(';')[0].split(':')[1]
        }
      });
    }

    const response = await genAI.models.generateContent({
      model: "gemini-3.1-pro-preview",
      contents: [{ parts }],
      config: {
        temperature: (100 - confidenceThreshold) / 100 * 0.5,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            fullText: { type: Type.STRING },
            highlights: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  box_2d: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                  pageIndex: { type: Type.NUMBER }
                },
                required: ["text", "box_2d"]
              }
            }
          },
          required: ["fullText", "highlights"]
        }
      }
    });

    const result = JSON.parse(response.text || '{}');
    return {
      text: result.fullText || 'No text could be extracted.',
      highlights: result.highlights || []
    };
  };

  const processBatch = async () => {
    if (queue.length === 0) return;
    if (!process.env.GEMINI_API_KEY) {
      setError('API Key is missing. Please configure your GEMINI_API_KEY.');
      return;
    }

    setIsBatchProcessing(true);
    setError(null);

    for (const item of queue) {
      if (item.status === 'completed') continue;

      setQueue(prev => prev.map(i => i.id === item.id ? { ...i, status: 'processing' } : i));

      try {
        const result = await performExtraction(item.preview, item.pdfData, item.fileType);
        
        setQueue(prev => prev.map(i => i.id === item.id ? { 
          ...i, 
          status: 'completed', 
          extractedText: result.text, 
          highlights: result.highlights 
        } : i));

        // Add to history
        const newId = crypto.randomUUID();
        const newItem: HistoryItem = {
          id: newId,
          text: result.text,
          timestamp: Date.now(),
          imagePreview: item.preview || undefined,
          pdfData: item.pdfData || undefined,
          fileType: item.fileType || 'image',
          language: LANGUAGES.find(l => l.code === selectedLanguage)?.name || 'Auto-detect',
          highlights: result.highlights
        };
        setHistory(prev => [newItem, ...prev].slice(0, 20));
      } catch (err) {
        console.error('Batch extraction error:', err);
        setQueue(prev => prev.map(i => i.id === item.id ? { ...i, status: 'error', error: 'Failed to extract text.' } : i));
      }
    }

    setIsBatchProcessing(false);
  };

  const extractText = async () => {
    if (!image && !pdfData) return;
    if (!process.env.GEMINI_API_KEY) {
      setError('API Key is missing. Please configure your GEMINI_API_KEY.');
      return;
    }

    setIsExtracting(true);
    setError(null);

    try {
      let parts: any[] = [];
      const langName = LANGUAGES.find(l => l.code === selectedLanguage)?.name || 'Auto-detect';
      const languageInstruction = selectedLanguage === 'auto' 
        ? "Detect the language automatically and extract all text."
        : `The text is in ${langName}. Please extract it accurately.`;

      const thresholdInstruction = confidenceThreshold > 75
        ? "Be extremely strict. Only extract text you are 100% certain about. If a character or word is even slightly blurry or ambiguous, omit it."
        : confidenceThreshold > 50
        ? "Be precise. Only extract text you are highly confident about. Mark ambiguous parts with [?]."
        : confidenceThreshold > 25
        ? "Extract all visible text. Try to resolve slightly ambiguous characters based on context."
        : "Extract everything possible. Even if text is very blurry, faint, or handwritten, make your best guess for every single character. Do not omit anything.";

      const prompt = fileType === 'pdf' 
        ? `Extract all text from this multi-page document. ${languageInstruction} ${thresholdInstruction}
           Return the result in JSON format with the following structure:
           {
             "fullText": "The complete extracted text in Markdown format, maintaining structure and formatting. Prefix text from each page with '--- Page X ---'.",
             "highlights": [
               {
                 "text": "A specific phrase or block of text",
                 "box_2d": [ymin, xmin, ymax, xmax],
                 "pageIndex": 0
               }
             ]
           }
           Coordinates [ymin, xmin, ymax, xmax] should be normalized to 1000. pageIndex is 0-based index of the image provided.`
        : `Extract all text from this image. ${languageInstruction} ${thresholdInstruction}
           Return the result in JSON format with the following structure:
           {
             "fullText": "The complete extracted text in Markdown format, maintaining structure and formatting.",
             "highlights": [
               {
                 "text": "A specific phrase or block of text",
                 "box_2d": [ymin, xmin, ymax, xmax]
               }
             ]
           }
           Coordinates [ymin, xmin, ymax, xmax] should be normalized to 1000.`;

      parts.push({ text: prompt });

      if (fileType === 'pdf' && pdfData) {
        const loadingTask = pdfjsLib.getDocument(pdfData);
        const pdf = await loadingTask.promise;
        const numPages = Math.min(pdf.numPages, 20); // Limit to 20 pages for stability
        
        for (let i = 1; i <= numPages; i++) {
          const page = await pdf.getPage(i);
          const viewport = page.getViewport({ scale: 2.0 }); // High resolution for OCR
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          canvas.height = viewport.height;
          canvas.width = viewport.width;
          
          if (context) {
            // @ts-ignore
            await page.render({ canvasContext: context, viewport }).promise;
            const pageBase64 = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
            parts.push({
              inlineData: {
                data: pageBase64,
                mimeType: 'image/jpeg'
              }
            });
          }
        }
        
        if (pdf.numPages > 20) {
          parts[0].text += `\n\nNote: Only the first 20 pages of this ${pdf.numPages}-page document are being processed.`;
        }
      } else if (image) {
        parts.push({
          inlineData: {
            data: image.split(',')[1],
            mimeType: image.split(';')[0].split(':')[1]
          }
        });
      } else {
        throw new Error('No data to process.');
      }

      const response = await genAI.models.generateContent({
        model: "gemini-3.1-pro-preview",
        contents: [{ parts }],
        config: {
          temperature: (100 - confidenceThreshold) / 100 * 0.5, // Lower threshold = higher temperature (more guessing)
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              fullText: { type: Type.STRING },
              highlights: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    text: { type: Type.STRING },
                    box_2d: { 
                      type: Type.ARRAY, 
                      items: { type: Type.NUMBER }
                    },
                    pageIndex: { type: Type.NUMBER }
                  },
                  required: ["text", "box_2d"]
                }
              }
            },
            required: ["fullText", "highlights"]
          }
        }
      });

      if (!response || !response.candidates || response.candidates.length === 0) {
        throw new Error('No response from the AI model.');
      }

      const result = JSON.parse(response.text || '{}');
      const text = result.fullText || 'No text could be extracted.';
      const extractedHighlights = result.highlights || [];
      
      setExtractedText(text);
      setHighlights(extractedHighlights);

      // Add to history
      const newId = crypto.randomUUID();
      const newItem: HistoryItem = {
        id: newId,
        text: text,
        timestamp: Date.now(),
        imagePreview: image || undefined,
        pdfData: pdfData || undefined,
        fileType: fileType || 'image',
        language: langName,
        highlights: extractedHighlights
      };
      setHistory(prev => [newItem, ...prev].slice(0, 20)); // Keep last 20
      setCurrentHistoryId(newId);
    } catch (err: any) {
      console.error('Extraction error:', err);
      
      let errorMessage = 'Failed to extract text. Please try again.';
      
      if (err.message?.includes('API_KEY_INVALID')) {
        errorMessage = 'Invalid API Key. Please check your configuration.';
      } else if (err.message?.includes('SAFETY')) {
        errorMessage = 'The image was flagged by safety filters. Please try another image.';
      } else if (err.message?.includes('429')) {
        errorMessage = 'Too many requests. Please wait a moment and try again.';
      } else if (err.message?.includes('network') || err.message?.includes('fetch')) {
        errorMessage = 'Network error. Please check your internet connection.';
      } else if (err.message) {
        errorMessage = `Error: ${err.message}`;
      }
      
      setError(errorMessage);
    } finally {
      setIsExtracting(false);
    }
  };

  const copyToClipboard = (textToCopy?: string) => {
    const text = textToCopy || extractedText;
    if (text) {
      navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const downloadPDF = async () => {
    if (!extractedText || !resultRef.current) return;

    setIsDownloading(true);
    try {
      // Create a temporary container for PDF rendering to ensure good formatting
      const element = document.createElement('div');
      element.style.padding = '40px';
      element.style.width = '595px'; // A4 width in pixels at 72dpi approx
      element.style.backgroundColor = 'white';
      element.style.color = 'black';
      element.style.fontFamily = '"Inter", "Noto Sans Devanagari", sans-serif';
      
      const title = document.createElement('h1');
      title.innerText = 'Real public School Extraction Result';
      title.style.fontSize = '24px';
      title.style.marginBottom = '20px';
      title.style.borderBottom = '1px solid #eee';
      title.style.paddingBottom = '10px';
      element.appendChild(title);

      const meta = document.createElement('p');
      meta.innerText = `Extracted on: ${new Date().toLocaleString()} | Language: ${LANGUAGES.find(l => l.code === selectedLanguage)?.name || 'Auto'}`;
      meta.style.fontSize = '12px';
      meta.style.color = '#666';
      meta.style.marginBottom = '30px';
      element.appendChild(meta);

      const content = document.createElement('div');
      content.style.whiteSpace = 'pre-wrap';
      content.style.fontSize = '14px';
      content.style.lineHeight = '1.6';
      content.innerText = extractedText;
      element.appendChild(content);

      document.body.appendChild(element);

      const canvas = await html2canvas(element, {
        scale: 2,
        useCORS: true,
        logging: false,
      });
      
      const imgData = canvas.toDataURL('image/png');
      const pdf = new jsPDF('p', 'mm', 'a4');
      const imgProps = pdf.getImageProperties(imgData);
      const pdfWidth = pdf.internal.pageSize.getWidth();
      const pdfHeight = (imgProps.height * pdfWidth) / imgProps.width;
      
      pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight);
      pdf.save(`realpublicschool-extraction-${Date.now()}.pdf`);

      document.body.removeChild(element);
    } catch (err) {
      console.error('PDF generation error:', err);
      setError('Failed to generate PDF. Please try again.');
    } finally {
      setIsDownloading(false);
    }
  };

  const reset = () => {
    setImage(null);
    setPdfData(null);
    setFileType(null);
    setExtractedText(null);
    setHighlights([]);
    setQueue([]);
    setIsBatchProcessing(false);
    setCurrentHistoryId(null);
    setError(null);
    setIsEditing(false);
    setRotation(0);
    setCrop(undefined);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const selectHistoryItem = (item: HistoryItem) => {
    setExtractedText(item.text);
    setHighlights(item.highlights || []);
    setCurrentHistoryId(item.id);
    if (item.imagePreview) {
      setImage(item.imagePreview);
    }
    if (item.pdfData) {
      setPdfData(item.pdfData);
    } else {
      setPdfData(null);
    }
    setFileType(item.fileType || 'image');
    setShowHistory(false);
  };

  const deleteHistoryItem = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setHistory(prev => prev.filter(item => item.id !== id));
  };

  const clearHistory = () => {
    setHistory([]);
    setShowClearConfirm(false);
  };

  return (
    <div className="min-h-screen bg-[#f5f5f5] text-zinc-900 font-sans selection:bg-emerald-100 selection:text-emerald-900 flex overflow-hidden">
      {/* Sidebar Overlay */}
      <AnimatePresence>
        {showHistory && (
          <>
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowHistory(false)}
              className="fixed inset-0 bg-black/20 backdrop-blur-sm z-40"
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed left-0 top-0 bottom-0 w-80 bg-white shadow-2xl z-50 flex flex-col border-r border-zinc-100"
            >
              <div className="p-6 border-b border-zinc-100 flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold">
                  <History size={18} className="text-emerald-600" />
                  <span>History</span>
                </div>
                <div className="flex items-center gap-2">
                  {history.length > 0 && (
                    <button 
                      onClick={() => setShowClearConfirm(true)}
                      className="text-xs font-medium text-zinc-400 hover:text-red-500 transition-colors flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-red-50"
                    >
                      <Trash2 size={14} />
                      Clear
                    </button>
                  )}
                  <button 
                    onClick={() => setShowHistory(false)}
                    className="p-2 hover:bg-zinc-100 rounded-full transition-colors"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {history.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center text-zinc-400 p-8">
                    <Clock size={32} className="mb-4 opacity-20" />
                    <p className="text-sm">No history yet. Start extracting text to see it here.</p>
                  </div>
                ) : (
                  history.map((item) => (
                    <div
                      key={item.id}
                      onClick={() => selectHistoryItem(item)}
                      className="group p-3 bg-zinc-50 hover:bg-emerald-50 rounded-2xl cursor-pointer transition-all border border-transparent hover:border-emerald-100 relative"
                    >
                      <div className="flex gap-3">
                        {item.imagePreview && (
                          <div className="w-12 h-12 rounded-lg overflow-hidden bg-white border border-zinc-200 shrink-0">
                            <img src={item.imagePreview} className="w-full h-full object-cover" alt="Preview" />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between mb-1">
                            <p className="text-xs font-medium text-zinc-400">
                              {new Date(item.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                            </p>
                            {item.language && (
                              <span className="text-[10px] bg-zinc-200 text-zinc-600 px-1.5 py-0.5 rounded uppercase font-bold">
                                {item.language}
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-zinc-700 line-clamp-2 leading-snug">
                            {item.text}
                          </p>
                        </div>
                        <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button 
                            onClick={(e) => deleteHistoryItem(e, item.id)}
                            className="p-1.5 hover:bg-red-100 text-zinc-400 hover:text-red-600 rounded-lg transition-colors"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {history.length > 0 && (
                <div className="p-4 border-t border-zinc-100">
                  <button 
                    onClick={clearHistory}
                    className="w-full py-2.5 text-xs font-medium text-zinc-500 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all flex items-center justify-center gap-2"
                  >
                    <Trash2 size={14} /> Clear All History
                  </button>
                </div>
              )}
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <div className="flex-1 flex flex-col h-screen overflow-y-auto">
        {/* Header */}
        <header className="max-w-5xl w-full mx-auto px-6 py-12 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-emerald-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-emerald-200">
              <TypeIcon size={24} />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">Real public School</h1>
              <p className="text-sm text-zinc-500">AI-Powered OCR Extractor</p>
            </div>
          </div>
          
          <button 
            onClick={() => setShowHistory(true)}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-zinc-200 rounded-xl text-sm font-medium text-zinc-600 hover:border-emerald-400 hover:text-emerald-600 transition-all shadow-sm active:scale-95"
          >
            <History size={18} />
            <span>History</span>
            {history.length > 0 && (
              <span className="w-5 h-5 bg-emerald-100 text-emerald-700 rounded-full flex items-center justify-center text-[10px]">
                {history.length}
              </span>
            )}
          </button>
        </header>

        <main className="max-w-5xl w-full mx-auto px-6 pb-24 grid grid-cols-1 lg:grid-cols-2 gap-12 flex-1">
          {/* Left Column: Upload & Preview */}
          <section className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">Input Image</h2>
              {image && (
                <div className="flex items-center gap-3">
                  {fileType === 'image' && (
                    <button 
                      onClick={() => setIsEditing(true)}
                      className="text-xs font-medium text-emerald-600 hover:text-emerald-700 flex items-center gap-1 transition-colors"
                    >
                      <CropIcon size={14} /> Edit
                    </button>
                  )}
                  <button 
                    onClick={reset}
                    className="text-xs font-medium text-zinc-500 hover:text-zinc-800 flex items-center gap-1 transition-colors"
                  >
                    <X size={14} /> Clear
                  </button>
                </div>
              )}
            </div>

            {!image ? (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                onDragOver={onDragOver}
                onDrop={onDrop}
                onClick={() => fileInputRef.current?.click()}
                className="aspect-square bg-white border-2 border-dashed border-zinc-200 rounded-3xl flex flex-col items-center justify-center gap-4 cursor-pointer hover:border-emerald-400 hover:bg-emerald-50/30 transition-all group"
              >
                <div className="w-16 h-16 bg-zinc-50 rounded-full flex items-center justify-center text-zinc-400 group-hover:text-emerald-500 group-hover:bg-white transition-all shadow-sm">
                  <Upload size={28} />
                </div>
                <div className="text-center">
                  <p className="font-medium text-zinc-800">Drop your image or PDF here</p>
                  <p className="text-sm text-zinc-500 mt-1">or click to browse files</p>
                  <div className="mt-4 flex items-center justify-center gap-3">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        startCamera();
                      }}
                      className="flex items-center gap-2 px-4 py-2 bg-emerald-50 text-emerald-700 rounded-xl text-sm font-medium hover:bg-emerald-100 transition-all active:scale-95"
                    >
                      <Camera size={18} /> Take Photo
                    </button>
                  </div>
                </div>
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  onChange={handleFileChange} 
                  className="hidden" 
                  accept="image/*,application/pdf"
                />
              </motion.div>
            ) : (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className="relative aspect-square bg-white rounded-3xl overflow-hidden shadow-xl shadow-zinc-200/50 border border-zinc-100 flex items-center justify-center p-4"
              >
                <div className="relative">
                  <img 
                    src={image} 
                    alt="Upload preview" 
                    className="max-w-full max-h-full block rounded-lg"
                    referrerPolicy="no-referrer"
                  />
                  <HighlightOverlay highlights={highlights} />
                </div>
                <div className="absolute inset-0 bg-black/0 hover:bg-black/5 transition-colors pointer-events-none" />
              </motion.div>
            )}

            {/* Language Selection */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-xs font-semibold text-zinc-500 flex items-center gap-1.5 px-1">
                  <Languages size={14} /> Target Language
                </label>
                <div className="relative group">
                  <select 
                    value={selectedLanguage}
                    onChange={(e) => setSelectedLanguage(e.target.value)}
                    className="w-full appearance-none bg-white border border-zinc-200 rounded-xl px-4 py-3 text-sm font-medium text-zinc-700 outline-none focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 transition-all cursor-pointer pr-10"
                  >
                    {LANGUAGES.map(lang => (
                      <option key={lang.code} value={lang.code}>{lang.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={16} className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-400 pointer-events-none group-hover:text-zinc-600 transition-colors" />
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-semibold text-zinc-500 flex items-center justify-between px-1">
                  <span className="flex items-center gap-1.5">
                    <Sliders size={14} /> Confidence Threshold
                  </span>
                  <span className="text-emerald-600 font-bold">{confidenceThreshold}%</span>
                </label>
                <div className="px-1 pt-2">
                  <input 
                    type="range" 
                    min="0" 
                    max="100" 
                    value={confidenceThreshold}
                    onChange={(e) => setConfidenceThreshold(parseInt(e.target.value))}
                    className="w-full h-2 bg-zinc-200 rounded-lg appearance-none cursor-pointer accent-emerald-500"
                  />
                  <div className="flex justify-between text-[10px] text-zinc-400 mt-1 font-medium">
                    <span>Aggressive</span>
                    <span>Balanced</span>
                    <span>Strict</span>
                  </div>
                </div>
              </div>
            </div>

            <button
              disabled={(!image && queue.length === 0) || isExtracting || isBatchProcessing}
              onClick={queue.length > 1 ? processBatch : extractText}
              className="w-full py-4 bg-zinc-900 text-white rounded-2xl font-medium shadow-lg shadow-zinc-300 hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2 active:scale-[0.98]"
            >
              {isExtracting || isBatchProcessing ? (
                <>
                  <Loader2 className="animate-spin" size={20} />
                  {isBatchProcessing ? 'Processing Batch...' : 'Extracting Text...'}
                </>
              ) : (
                <>
                  <FileText size={20} />
                  {queue.length > 1 ? `Process Batch (${queue.length} files)` : 'Extract Text'}
                </>
              )}
            </button>

            {/* Batch Queue */}
            {queue.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Processing Queue</h2>
                  <div className="flex items-center gap-3">
                    <button 
                      onClick={() => setQueue([])}
                      className="text-[10px] font-bold text-zinc-400 hover:text-red-500 transition-colors uppercase tracking-wider"
                    >
                      Clear Queue
                    </button>
                    <span className="text-[10px] font-bold text-zinc-400 bg-zinc-100 px-2 py-0.5 rounded-full">
                      {queue.filter(i => i.status === 'completed').length} / {queue.length} Done
                    </span>
                  </div>
                </div>
                <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pr-2 scrollbar-thin scrollbar-thumb-zinc-200">
                  <AnimatePresence initial={false}>
                    {queue.map((item) => (
                      <motion.div
                        key={item.id}
                        layout
                        initial={{ opacity: 0, x: -20 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 20 }}
                        onClick={() => selectQueueItem(item)}
                        className={`group p-2 rounded-xl border transition-all cursor-pointer flex items-center gap-3 ${
                          image === item.preview 
                            ? 'bg-emerald-50 border-emerald-200 shadow-sm' 
                            : 'bg-white border-zinc-100 hover:border-zinc-200'
                        }`}
                      >
                        <div className="w-10 h-10 rounded-lg overflow-hidden bg-zinc-50 border border-zinc-100 shrink-0 relative">
                          <img src={item.preview} className="w-full h-full object-cover" alt="Preview" />
                          {item.status === 'processing' && (
                            <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                              <Loader2 size={14} className="text-white animate-spin" />
                            </div>
                          )}
                          {item.status === 'completed' && (
                            <div className="absolute inset-0 bg-emerald-500/20 flex items-center justify-center">
                              <Check size={14} className="text-emerald-600" />
                            </div>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-medium text-zinc-700 truncate">{item.name}</p>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className={`text-[9px] font-bold uppercase tracking-wider ${
                              item.status === 'completed' ? 'text-emerald-600' :
                              item.status === 'processing' ? 'text-blue-600' :
                              item.status === 'error' ? 'text-red-600' : 'text-zinc-400'
                            }`}>
                              {item.status}
                            </span>
                            {item.fileType === 'pdf' && (
                              <span className="text-[9px] bg-zinc-100 text-zinc-500 px-1 rounded font-bold">PDF</span>
                            )}
                          </div>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            removeFromQueue(item.id);
                          }}
                          className="p-1.5 text-zinc-300 hover:text-red-500 hover:bg-red-50 rounded-lg transition-all opacity-0 group-hover:opacity-100"
                        >
                          <X size={14} />
                        </button>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              </div>
            )}

            {error && (
              <motion.div 
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-4 bg-red-50 border border-red-100 rounded-2xl flex items-start gap-3 text-red-700 text-sm relative overflow-hidden"
              >
                <div className="absolute top-0 left-0 w-1 h-full bg-red-500" />
                <AlertCircle size={18} className="shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="font-semibold mb-0.5">Something went wrong</p>
                  <p className="opacity-90 leading-relaxed mb-3">{error}</p>
                  <button 
                    onClick={() => setError(null)}
                    className="px-3 py-1.5 bg-red-100 hover:bg-red-200 text-red-700 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 active:scale-95"
                  >
                    <X size={14} /> Dismiss Message
                  </button>
                </div>
              </motion.div>
            )}
          </section>

          {/* Right Column: Results */}
          <section className="space-y-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">Extracted Content</h2>
                {extractedText && (
                  <div className="flex items-center gap-1.5 px-2 py-0.5 bg-emerald-50 text-emerald-600 rounded-full text-[10px] font-bold uppercase tracking-widest">
                    <div className="w-1 h-1 bg-emerald-500 rounded-full animate-pulse" />
                    Auto-Saved
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                {extractedText && (
                  <>
                    <button 
                      onClick={downloadPDF}
                      disabled={isDownloading}
                      className="text-xs font-medium text-zinc-600 hover:text-zinc-800 flex items-center gap-1.5 transition-colors bg-zinc-100 px-3 py-1.5 rounded-full disabled:opacity-50"
                    >
                      {isDownloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                      {isDownloading ? 'Generating...' : 'Download PDF'}
                    </button>
                    <button 
                      onClick={() => copyToClipboard()}
                      className="text-xs font-medium text-emerald-600 hover:text-emerald-700 flex items-center gap-1.5 transition-colors bg-emerald-50 px-3 py-1.5 rounded-full"
                    >
                      {copied ? <Check size={14} /> : <Copy size={14} />}
                      {copied ? 'Copied!' : 'Copy Text'}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div 
              ref={resultRef}
              className="min-h-[400px] h-full bg-white rounded-3xl border border-zinc-100 shadow-sm p-8 relative overflow-hidden"
            >
              <AnimatePresence mode="wait">
                {!extractedText && !isExtracting ? (
                  <motion.div 
                    key="empty"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="h-full flex flex-col items-center justify-center text-center text-zinc-400 gap-4"
                  >
                    <div className="w-12 h-12 bg-zinc-50 rounded-2xl flex items-center justify-center">
                      <ImageIcon size={24} />
                    </div>
                    <p className="max-w-[200px] text-sm leading-relaxed">
                      Upload an image and click extract to see the text here.
                    </p>
                  </motion.div>
                ) : isExtracting ? (
                  <motion.div 
                    key="loading"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="h-full flex flex-col items-center justify-center gap-6"
                  >
                    <div className="relative">
                      <div className="w-16 h-16 border-4 border-emerald-100 rounded-full" />
                      <div className="w-16 h-16 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin absolute top-0 left-0" />
                    </div>
                    <div className="text-center space-y-1">
                      <p className="font-medium text-zinc-800">Analyzing {fileType === 'pdf' ? 'Document' : 'Image'}</p>
                      <p className="text-xs text-zinc-500">
                        {fileType === 'pdf' ? 'Processing multiple pages with Gemini...' : 'Gemini is reading the text...'}
                      </p>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div 
                    key="result"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="h-full flex flex-col"
                  >
                    <textarea
                      value={extractedText || ''}
                      onChange={(e) => setExtractedText(e.target.value)}
                      className="flex-1 w-full bg-transparent border-none outline-none resize-none font-sans text-zinc-800 leading-relaxed text-sm placeholder:text-zinc-300"
                      placeholder="Extracted text will appear here..."
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </section>
        </main>

        {/* Footer */}
        <footer className="max-w-5xl w-full mx-auto px-6 py-12 border-t border-zinc-200/50 flex flex-col md:flex-row items-center justify-between gap-6 text-zinc-400 text-xs shrink-0">
          <p>© 2024 Real public School. Powered by Google Gemini.</p>
          <div className="flex items-center gap-6">
            <a href="#" className="hover:text-zinc-600 transition-colors">Privacy</a>
            <a href="#" className="hover:text-zinc-600 transition-colors">Terms</a>
            <a href="#" className="hover:text-zinc-600 transition-colors">API Status</a>
          </div>
        </footer>

        {/* Image Editor Modal */}
        <AnimatePresence>
          {isEditing && image && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsEditing(false)}
                className="absolute inset-0 bg-zinc-900/80 backdrop-blur-md"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                className="relative w-full max-w-4xl bg-white rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
              >
                <div className="p-6 border-b border-zinc-100 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 bg-emerald-100 text-emerald-600 rounded-lg flex items-center justify-center">
                      <CropIcon size={18} />
                    </div>
                    <h3 className="font-semibold">Edit Image</h3>
                  </div>
                  <button 
                    onClick={() => setIsEditing(false)}
                    className="p-2 hover:bg-zinc-100 rounded-full transition-colors"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="flex-1 overflow-auto p-6 bg-zinc-50 flex items-center justify-center min-h-0">
                  <div className="relative max-w-full max-h-full">
                    <ReactCrop
                      crop={crop}
                      onChange={(c) => setCrop(c)}
                      onComplete={(c) => setCompletedCrop(c)}
                      className="max-h-full"
                    >
                      <img
                        ref={imgRef}
                        src={image}
                        alt="Edit"
                        onLoad={onImageLoad}
                        style={{ transform: `rotate(${rotation}deg)`, transition: 'transform 0.2s ease' }}
                        className="max-w-full max-h-[60vh] object-contain"
                      />
                    </ReactCrop>
                  </div>
                </div>

                <div className="p-6 border-t border-zinc-100 bg-white flex flex-col sm:flex-row items-center justify-between gap-4 shrink-0">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setRotation((prev) => (prev + 90) % 360)}
                      className="flex items-center gap-2 px-4 py-2 bg-zinc-100 hover:bg-zinc-200 rounded-xl text-sm font-medium text-zinc-700 transition-all active:scale-95"
                    >
                      <RotateCw size={16} /> Rotate 90°
                    </button>
                    <button
                      onClick={() => {
                        setCrop(undefined);
                        setCompletedCrop(undefined);
                      }}
                      className="px-4 py-2 text-sm font-medium text-zinc-500 hover:text-zinc-800 transition-colors"
                    >
                      Reset Crop
                    </button>
                  </div>
                  <div className="flex items-center gap-3 w-full sm:w-auto">
                    <button
                      onClick={() => setIsEditing(false)}
                      className="flex-1 sm:flex-none px-6 py-2.5 bg-white border border-zinc-200 rounded-xl text-sm font-medium text-zinc-600 hover:bg-zinc-50 transition-all"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={applyEdit}
                      className="flex-1 sm:flex-none px-8 py-2.5 bg-emerald-600 text-white rounded-xl text-sm font-medium shadow-lg shadow-emerald-200 hover:bg-emerald-700 transition-all active:scale-95"
                    >
                      Apply Changes
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Clear History Confirmation Modal */}
        <AnimatePresence>
          {showClearConfirm && (
            <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowClearConfirm(false)}
                className="absolute inset-0 bg-zinc-900/60 backdrop-blur-sm"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 10 }}
                className="relative w-full max-w-sm bg-white rounded-3xl shadow-2xl p-8 text-center"
              >
                <div className="w-16 h-16 bg-red-50 text-red-500 rounded-2xl flex items-center justify-center mx-auto mb-6">
                  <Trash2 size={32} />
                </div>
                <h3 className="text-xl font-bold text-zinc-900 mb-2">Clear History?</h3>
                <p className="text-zinc-500 mb-8">This action cannot be undone. All your past extractions will be permanently deleted.</p>
                <div className="flex flex-col gap-3">
                  <button
                    onClick={clearHistory}
                    className="w-full py-3 bg-red-500 text-white rounded-xl font-semibold shadow-lg shadow-red-100 hover:bg-red-600 transition-all active:scale-95"
                  >
                    Yes, Clear All
                  </button>
                  <button
                    onClick={() => setShowClearConfirm(false)}
                    className="w-full py-3 bg-zinc-100 text-zinc-600 rounded-xl font-semibold hover:bg-zinc-200 transition-all active:scale-95"
                  >
                    Cancel
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Camera Modal */}
        <AnimatePresence>
          {isCameraOpen && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 md:p-8">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={stopCamera}
                className="absolute inset-0 bg-zinc-900/90 backdrop-blur-sm"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                className="relative w-full max-w-2xl bg-white rounded-[32px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
              >
                <div className="p-6 border-b border-zinc-100 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-emerald-50 rounded-2xl flex items-center justify-center text-emerald-600">
                      <Camera size={20} />
                    </div>
                    <div>
                      <h3 className="font-bold text-zinc-900">Camera</h3>
                      <p className="text-xs text-zinc-500">Capture a photo for extraction</p>
                    </div>
                  </div>
                  <button
                    onClick={stopCamera}
                    className="p-2 hover:bg-zinc-100 rounded-full transition-colors"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="flex-1 overflow-hidden bg-black flex items-center justify-center relative">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    className="w-full h-full object-contain"
                  />
                  <canvas ref={canvasRef} className="hidden" />
                </div>

                <div className="p-8 border-t border-zinc-100 bg-white flex items-center justify-center gap-6 shrink-0">
                  <button
                    onClick={stopCamera}
                    className="px-6 py-3 bg-zinc-100 text-zinc-600 rounded-2xl font-medium hover:bg-zinc-200 transition-all active:scale-95"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={capturePhoto}
                    className="w-20 h-20 bg-emerald-600 text-white rounded-full flex items-center justify-center shadow-xl shadow-emerald-200 hover:bg-emerald-700 transition-all active:scale-90 border-4 border-emerald-50"
                  >
                    <div className="w-12 h-12 rounded-full border-2 border-white/50" />
                  </button>
                  <div className="w-[88px]" /> {/* Spacer to balance the layout */}
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
