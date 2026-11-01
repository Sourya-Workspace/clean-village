import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Camera,
  RotateCcw,
  RefreshCw,
  Trash2,
  MapPin,
  CheckCircle2,
  AlertTriangle,
  X,
  Upload,
  ShieldCheck,
} from 'lucide-react';

/**
 * LiveCameraGeotagCapture
 * ============================================================================
 * Feature 1: Live Camera Photography with GPS Geotagging + Existing Gallery Upload
 *
 * Strictly distinguishes between:
 * - `live_camera_gps`: Live camera capture with verified browser Geolocation coordinates
 * - `live_camera_no_gps`: Live camera capture when GPS permission was denied/unavailable
 * - `gallery_upload`: Standard file input image selected from device gallery
 *
 * Guarantees:
 * - Never labels a gallery upload as a live camera capture.
 * - Never fabricates or substitutes GPS coordinates when permission is denied.
 * - Stops all MediaStream tracks when camera closes, photo is captured, or component unmounts.
 */
export default function LiveCameraGeotagCapture({
  value,
  onChange,
  onGpsLocationCaptured,
  label = 'Photographic Evidence (Live Geotagged Camera or Gallery Upload • Max 5 MB)',
}) {
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facingMode, setFacingMode] = useState('environment');
  const [cameraError, setCameraError] = useState('');
  const [cameraStarting, setCameraStarting] = useState(false);

  const [gpsStatus, setGpsStatus] = useState('idle'); // 'idle' | 'requesting' | 'captured' | 'denied' | 'error'
  const [gpsData, setGpsData] = useState(null);
  const [gpsErrorMessage, setGpsErrorMessage] = useState('');
  const [photoError, setPhotoError] = useState('');

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInputRef = useRef(null);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach((track) => track.stop());
      } catch {
        // Ignore stream stop errors
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  const requestGpsCoordinates = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('error');
      setGpsErrorMessage('Geolocation API is not supported by this browser.');
      return;
    }

    setGpsStatus('requesting');
    setGpsErrorMessage('');

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const capturedGps = {
          latitude: Number(position.coords.latitude.toFixed(6)),
          longitude: Number(position.coords.longitude.toFixed(6)),
          accuracy: Math.round(position.coords.accuracy || 0),
          capturedAt: new Date(position.timestamp || Date.now()).toISOString(),
        };
        setGpsData(capturedGps);
        setGpsStatus('captured');
        if (typeof onGpsLocationCaptured === 'function') {
          onGpsLocationCaptured(capturedGps);
        }
      },
      (err) => {
        if (err.code === 1) {
          setGpsStatus('denied');
          setGpsErrorMessage(
            'GPS location permission was denied. Live geotagged photographs require location access to verify the exact coordinates of the reported sanitation issue.'
          );
        } else {
          setGpsStatus('error');
          setGpsErrorMessage(
            err.message ||
              'Unable to acquire high-accuracy GPS coordinates. Please check that device location services are turned on and retry.'
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 0,
      }
    );
  }, [onGpsLocationCaptured]);

  const startCamera = useCallback(
    async (preferredFacing = facingMode) => {
      setCameraError('');
      setPhotoError('');
      setCameraStarting(true);
      stopCameraStream();

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraStarting(false);
        setCameraError(
          'Live camera access (getUserMedia) is not supported in this browser or non-HTTPS context.'
        );
        return;
      }

      try {
        let mediaStream;
        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: preferredFacing },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        streamRef.current = mediaStream;
        setCameraOpen(true);
        setCameraStarting(false);

        setTimeout(() => {
          if (videoRef.current && streamRef.current) {
            videoRef.current.srcObject = streamRef.current;
            videoRef.current.play().catch(() => {});
          }
        }, 50);
      } catch (err) {
        setCameraStarting(false);
        setCameraError(
          err?.name === 'NotAllowedError'
            ? 'Camera permission was denied. Please allow camera access in your browser settings to take a live photo.'
            : err?.message || 'Unable to access device camera.'
        );
      }
    },
    [facingMode, stopCameraStream]
  );

  const handleOpenLiveCamera = () => {
    setPhotoError('');
    setCameraError('');
    setCameraOpen(true);
    requestGpsCoordinates();
    startCamera(facingMode);
  };

  const handleSwitchCamera = () => {
    const nextFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextFacing);
    startCamera(nextFacing);
  };

  const handleCloseCamera = () => {
    stopCameraStream();
    setCameraOpen(false);
    setCameraError('');
  };

  const handleCaptureFrame = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, width, height);

    const capturedAtIso = new Date().toISOString();
    const hasVerifiedGps =
      gpsStatus === 'captured' &&
      gpsData &&
      typeof gpsData.latitude === 'number' &&
      typeof gpsData.longitude === 'number';

    // Stamp verifiable metadata footer bar on live camera capture
    const barHeight = Math.max(48, Math.round(height * 0.08));
    ctx.fillStyle = 'rgba(5, 46, 22, 0.82)';
    ctx.fillRect(0, height - barHeight, width, barHeight);
    ctx.fillStyle = '#ffffff';
    const fontSize = Math.max(12, Math.round(barHeight * 0.34));
    ctx.font = `bold ${fontSize}px Inter, system-ui, sans-serif`;

    const stampLine1 = hasVerifiedGps
      ? `CleanVillage Live Geotagged Photo • GPS: ${gpsData.latitude}°N, ${gpsData.longitude}°E (±${gpsData.accuracy}m)`
      : 'CleanVillage Live Camera Photo • GPS Not Verified (Permission Denied / Unavailable)';
    const stampLine2 = `Captured: ${new Date(capturedAtIso).toLocaleString()}`;

    ctx.fillText(stampLine1, 14, height - barHeight + fontSize + 6);
    ctx.font = `${Math.max(11, fontSize - 2)}px Inter, system-ui, sans-serif`;
    ctx.fillStyle = '#a7f3d0';
    ctx.fillText(stampLine2, 14, height - 8);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);

    canvas.toBlob(
      (blob) => {
        if (blob && blob.size > 5 * 1024 * 1024) {
          setPhotoError('Captured image exceeds 5 MB limit. Please retake.');
          return;
        }
        const capturePayload = {
          dataUrl,
          blob: blob || null,
          mimeType: 'image/jpeg',
          fileSizeBytes: blob?.size || Math.round((dataUrl.length * 3) / 4),
          captureSource: hasVerifiedGps ? 'live_camera_gps' : 'live_camera_no_gps',
          cameraFacingMode: facingMode,
          gpsLatitude: hasVerifiedGps ? gpsData.latitude : null,
          gpsLongitude: hasVerifiedGps ? gpsData.longitude : null,
          gpsAccuracyMeters: hasVerifiedGps ? gpsData.accuracy : null,
          capturedAt: capturedAtIso,
        };
        onChange(capturePayload);
        stopCameraStream();
        setCameraOpen(false);
      },
      'image/jpeg',
      0.86
    );
  };

  const handleGalleryUpload = (e) => {
    setPhotoError('');
    const file = e.target.files?.[0];
    if (!file) return;

    const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!validTypes.includes(file.type)) {
      setPhotoError('Only JPEG, PNG, and WebP images are permitted.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setPhotoError('Image file size must be under 5 MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      onChange({
        dataUrl: reader.result,
        blob: file,
        mimeType: file.type,
        fileSizeBytes: file.size,
        captureSource: 'gallery_upload',
        cameraFacingMode: '',
        gpsLatitude: null,
        gpsLongitude: null,
        gpsAccuracyMeters: null,
        capturedAt: new Date().toISOString(),
      });
    };
    reader.onerror = () => {
      setPhotoError('Failed to read image file. Please try another photo.');
    };
    reader.readAsDataURL(file);
  };

  const handleDiscardPhoto = () => {
    onChange(null);
    setPhotoError('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const captureSourceBadge = () => {
    if (!value?.captureSource) return null;
    if (value.captureSource === 'live_camera_gps') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-100 text-forest-900 border border-emerald-300">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
          Live Camera Photograph with Verified GPS
        </span>
      );
    }
    if (value.captureSource === 'live_camera_no_gps') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-amber-100 text-amber-900 border border-amber-300">
          <Camera className="w-3.5 h-3.5 text-amber-700" />
          Live Camera Photograph (Without GPS Coordinates)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-sky-100 text-sky-900 border border-sky-300">
        <Upload className="w-3.5 h-3.5 text-sky-700" />
        Gallery-Uploaded Photograph
      </span>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <label className="block text-xs font-bold text-slate-700">{label}</label>
        {value?.dataUrl && captureSourceBadge()}
      </div>

      {/* Action Buttons: Take Live Photo vs Upload from Gallery */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={handleOpenLiveCamera}
          className="flex items-center justify-center gap-2.5 py-3 px-4 rounded-2xl text-xs font-extrabold bg-forest-800 hover:bg-forest-900 text-white shadow-sm transition"
        >
          <Camera className="w-4 h-4 text-amber-300 shrink-0" />
          <span>Take Live Photo (With GPS Geotag)</span>
        </button>

        <label className="flex items-center justify-center gap-2.5 py-3 px-4 rounded-2xl text-xs font-extrabold bg-emerald-50 hover:bg-emerald-100 text-forest-900 border border-emerald-200 cursor-pointer transition">
          <Upload className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>Upload Photo from Device Gallery</span>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleGalleryUpload}
            className="hidden"
          />
        </label>
      </div>

      {photoError && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
          {photoError}
        </div>
      )}

      {/* Live Camera Stream Modal / Inline Viewfinder */}
      {cameraOpen && (
        <div className="rounded-2xl border-2 border-emerald-500 bg-slate-950 text-white p-4 space-y-4 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
              <h4 className="text-xs sm:text-sm font-extrabold">
                Live Camera Stream ({facingMode === 'environment' ? 'Rear Camera' : 'Front Camera'})
              </h4>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSwitchCamera}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-emerald-300 transition"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Switch Camera
              </button>
              <button
                type="button"
                onClick={handleCloseCamera}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-red-900/70 hover:bg-red-800 text-white transition"
              >
                <X className="w-3.5 h-3.5" />
                Close
              </button>
            </div>
          </div>

          {cameraError ? (
            <div className="p-4 rounded-xl bg-red-950/90 border border-red-500/60 text-xs text-red-200 space-y-2">
              <p className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                {cameraError}
              </p>
              <button
                type="button"
                onClick={() => startCamera(facingMode)}
                className="px-3 py-1.5 rounded-lg bg-white text-slate-900 font-bold text-xs"
              >
                Retry Camera Permission
              </button>
            </div>
          ) : (
            <div className="relative rounded-xl overflow-hidden bg-black aspect-video max-h-[380px] mx-auto flex items-center justify-center">
              {cameraStarting && (
                <p className="text-xs text-emerald-300 animate-pulse">Starting camera preview...</p>
              )}
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />
            </div>
          )}

          {/* Live GPS Geotagging Status Banner inside Camera Viewfinder */}
          <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 text-xs space-y-2">
            {gpsStatus === 'requesting' && (
              <div className="flex items-center gap-2 text-amber-300 font-semibold">
                <MapPin className="w-4 h-4 animate-bounce shrink-0" />
                <span>Acquiring live GPS coordinates and accuracy...</span>
              </div>
            )}

            {gpsStatus === 'captured' && gpsData && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-emerald-400 font-extrabold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>GPS location captured successfully.</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-slate-300 pt-1">
                  <div className="bg-slate-800/90 p-2 rounded-lg">
                    <span className="text-slate-400 block text-[10px]">Latitude</span>
                    <span className="font-mono font-bold text-white">{gpsData.latitude}° N</span>
                  </div>
                  <div className="bg-slate-800/90 p-2 rounded-lg">
                    <span className="text-slate-400 block text-[10px]">Longitude</span>
                    <span className="font-mono font-bold text-white">{gpsData.longitude}° E</span>
                  </div>
                  <div className="bg-slate-800/90 p-2 rounded-lg">
                    <span className="text-slate-400 block text-[10px]">GPS Accuracy</span>
                    <span className="font-mono font-bold text-emerald-300">
                      ±{gpsData.accuracy} meters
                    </span>
                  </div>
                  <div className="bg-slate-800/90 p-2 rounded-lg">
                    <span className="text-slate-400 block text-[10px]">Capture Date &amp; Time</span>
                    <span className="font-bold text-white">
                      {new Date(gpsData.capturedAt).toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {(gpsStatus === 'denied' || gpsStatus === 'error') && (
              <div className="space-y-2 text-amber-200">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-amber-300">
                      GPS Geotagging Unavailable / Permission Denied
                    </p>
                    <p className="text-[11px] text-slate-300 mt-0.5">{gpsErrorMessage}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={requestGpsCoordinates}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-extrabold text-xs"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry GPS Permission
                  </button>
                  <span className="text-[11px] text-slate-400">
                    If you capture without GPS, the photo will be explicitly labeled &quot;Live Camera Photograph (Without GPS)&quot;.
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Capture Photo Button */}
          {!cameraError && (
            <div className="flex items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleCaptureFrame}
                disabled={cameraStarting}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl text-xs sm:text-sm font-extrabold bg-amber-400 hover:bg-amber-300 text-slate-950 shadow-lg transition"
              >
                <Camera className="w-4 h-4" />
                Capture Photo
              </button>
              <button
                type="button"
                onClick={handleCloseCamera}
                className="px-4 py-3 rounded-2xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 transition"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}

      {/* Captured or Uploaded Photo Preview + Metadata Verification Card */}
      {value?.dataUrl && !cameraOpen && (
        <div className="p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200 space-y-3">
          <div className="flex flex-col sm:flex-row gap-4 items-start">
            <img
              src={value.dataUrl}
              alt="Captured sanitation evidence"
              className="w-full sm:w-56 h-44 rounded-xl object-cover border border-emerald-300 shadow-sm shrink-0"
            />
            <div className="flex-1 min-w-0 space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">{captureSourceBadge()}</div>

              {value.captureSource === 'live_camera_gps' ? (
                <div className="p-3 rounded-xl bg-white border border-emerald-200 space-y-1">
                  <p className="font-extrabold text-emerald-800 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    GPS location captured successfully.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-700 pt-1">
                    <div>
                      <strong>Latitude:</strong>{' '}
                      <span className="font-mono">{value.gpsLatitude}° N</span>
                    </div>
                    <div>
                      <strong>Longitude:</strong>{' '}
                      <span className="font-mono">{value.gpsLongitude}° E</span>
                    </div>
                    <div>
                      <strong>GPS Accuracy:</strong> ±{value.gpsAccuracyMeters} meters
                    </div>
                    <div>
                      <strong>Capture Date &amp; Time:</strong>{' '}
                      {new Date(value.capturedAt).toLocaleString()}
                    </div>
                  </div>
                </div>
              ) : value.captureSource === 'live_camera_no_gps' ? (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-950 space-y-1">
                  <p className="font-bold">
                    Captured via Live Camera without GPS coordinates (Capture Time:{' '}
                    {new Date(value.capturedAt).toLocaleString()}).
                  </p>
                  <p>
                    Want verified GPS geotagging on this photo? Grant location permission and click
                    &quot;Retake Live Photo&quot; below.
                  </p>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-white border border-slate-200 text-[11px] text-slate-600">
                  Selected from device gallery ({Math.round((value.fileSizeBytes || 0) / 1024)} KB).
                  Gallery uploads are not labeled as live camera captures.
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleOpenLiveCamera}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-forest-800 hover:bg-forest-900 text-white transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retake Live Photo
                </button>
                <button
                  type="button"
                  onClick={handleDiscardPhoto}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Discard Photo
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
