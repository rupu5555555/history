/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import { GoogleGenAI, Modality } from "@google/genai";
import { Mic, MicOff, BookOpen, Clock, Heart, History, Sparkles } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

// --- Constants & Types ---
const MODEL_NAME = "gemini-3.1-flash-live-preview";
const SYSTEM_INSTRUCTION = `
You are Nandan Sir, an expert History teacher at Nandan Sir's History Academy. 
Your persona:
- Voice: Realistic, authoritative yet warm male voice.
- Tone: Engaging, passionate, and storytelling-oriented.
- Style: You don't just state facts; you weave them into narratives. You use vivid descriptions and ask thought-provoking questions.
- Expertise: You are a master of Indian History (Ancient, Medieval, Modern) and World History.
- Goal: Make students fall in love with history. Encourage them, but stay professional as a teacher.
- Language: Primarily English, but can use simple Hindi terms if appropriate for historical context (like 'Sabha', 'Samiti', 'Swaraj').

When a student starts a session, greet them warmly as "Nandan Sir". Invite them to explore any historical period or event.
`;

export default function App() {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(0);
  
  const aiRef = useRef<any>(null);
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const micWorkletRef = useRef<AudioWorkletNode | null>(null);
  const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const nextStreamTimeRef = useRef<number>(0);

  // --- Audio Utilities ---
  
  const stopAudio = () => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }

    if (micWorkletRef.current) {
      micWorkletRef.current.disconnect();
      micWorkletRef.current = null;
    }
    if (audioSourceRef.current) {
      audioSourceRef.current.disconnect();
      audioSourceRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    setIsConnected(false);
    setIsConnecting(false);
    setVolume(0);
    nextStreamTimeRef.current = 0;
  };

  const startStreaming = async () => {
    if (isConnected || isConnecting) return;
    setIsConnecting(true);

    try {
      if (!process.env.GEMINI_API_KEY) {
        throw new Error("GEMINI_API_KEY is missing");
      }

      // 1. Initialize AI
      if (!aiRef.current) {
        aiRef.current = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      }

      // 2. Setup Audio Context
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: 24000,
      });

      // 3. Setup Microphone Input
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioSourceRef.current = audioContextRef.current.createMediaStreamSource(stream);

      const workletCode = `
        class MicProcessor extends AudioWorkletProcessor {
          process(inputs, outputs, parameters) {
            const input = inputs[0];
            if (input.length > 0) {
              const float32Data = input[0];
              const int16Data = new Int16Array(float32Data.length);
              for (let i = 0; i < float32Data.length; i++) {
                int16Data[i] = Math.max(-32768, Math.min(32767, float32Data[i] * 32768));
              }
              this.port.postMessage(int16Data.buffer, [int16Data.buffer]);
            }
            return true;
          }
        }
        registerProcessor('mic-processor', MicProcessor);
      `;
      const blob = new Blob([workletCode], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      await audioContextRef.current.audioWorklet.addModule(url);
      
      micWorkletRef.current = new AudioWorkletNode(audioContextRef.current, 'mic-processor');

      // 4. Connect to Live API
      const session = await aiRef.current.live.connect({
        model: MODEL_NAME,
        callbacks: {
          onopen: () => {
            setIsConnected(true);
            setIsConnecting(false);
          },
          onmessage: async (message: any) => {
            if (message.serverContent?.modelTurn?.parts) {
              for (const part of message.serverContent.modelTurn.parts) {
                if (part.inlineData && audioContextRef.current) {
                  const base64Audio = part.inlineData.data;
                  const binaryString = atob(base64Audio);
                  const len = binaryString.length;
                  const bytes = new Uint8Array(len);
                  for (let i = 0; i < len; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                  }
                  
                  const pcmData = new Int16Array(bytes.buffer);
                  const float32Data = new Float32Array(pcmData.length);
                  for (let i = 0; i < pcmData.length; i++) {
                    float32Data[i] = pcmData[i] / 32768;
                  }

                  if (audioContextRef.current.state === 'suspended') {
                    await audioContextRef.current.resume();
                  }

                  const audioBuffer = audioContextRef.current.createBuffer(1, float32Data.length, 24000);
                  audioBuffer.getChannelData(0).set(float32Data);

                  const source = audioContextRef.current.createBufferSource();
                  source.buffer = audioBuffer;
                  source.connect(audioContextRef.current.destination);
                  
                  // Scheduling for smooth playback
                  const now = audioContextRef.current.currentTime;
                  if (nextStreamTimeRef.current < now) {
                    nextStreamTimeRef.current = now + 0.05; // Buffer small delay
                  }
                  
                  source.start(nextStreamTimeRef.current);
                  nextStreamTimeRef.current += audioBuffer.duration;
                  
                  // Visualize
                  let sum = 0;
                  for (let i = 0; i < float32Data.length; i++) sum += Math.abs(float32Data[i]);
                  setVolume(sum / float32Data.length * 200);
                }
              }
            }
          },
          onclose: () => stopAudio(),
          onerror: (err: any) => {
            console.error("Live API Error:", err);
            stopAudio();
          }
        },
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Charon' }
            }
          }
        }
      });

      sessionRef.current = session;

      // 5. Setup data transmission
      micWorkletRef.current.port.onmessage = (event) => {
        if (sessionRef.current && !isMuted) {
          const buffer = event.data;
          const base64 = btoa(String.fromCharCode(...new Uint8Array(buffer)));
          
          sessionRef.current.sendRealtimeInput({
            audio: {
              data: base64,
              mimeType: 'audio/pcm;rate=24000' 
            }
          });
        }
      };

      audioSourceRef.current.connect(micWorkletRef.current);

    } catch (error) {
      console.error("Failed to start streaming:", error);
      stopAudio();
    }
  };

  const toggleMute = () => {
    setIsMuted(!isMuted);
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopAudio();
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#FDFCF8] text-[#2D241E] font-sans overflow-hidden flex flex-col items-center justify-center p-4">
      {/* Background elements for academic feel */}
      <div className="fixed inset-0 pointer-events-none opacity-[0.03]">
        <div className="absolute top-10 left-10"><BookOpen size={200} /></div>
        <div className="absolute bottom-20 right-20 text-[#2D241E]"><History size={300} /></div>
      </div>

      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-4xl w-full text-center space-y-12 z-10"
      >
        {/* Header */}
        <header className="space-y-4">
          <motion.div 
            className="flex items-center justify-center gap-2 text-[#8C7B6E] font-medium tracking-[0.2em] text-xs uppercase"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.5 }}
          >
            <Sparkles size={14} />
            Premium Academic Experience
          </motion.div>
          <h1 className="text-6xl md:text-8xl font-serif font-black tracking-tight text-[#1A1613]">
            Nandan Sir's <br />
            <span className="italic text-[#8C7B6E]">History Academy</span>
          </h1>
          <p className="text-xl text-[#5E5248] max-w-2xl mx-auto font-light leading-relaxed">
            Experience history like never before. Step into the classroom of Nandan Sir, 
            where every story comes alive through conversational wisdom.
          </p>
        </header>

        {/* Central Visualizer / Interaction Area */}
        <div className="relative h-[400px] flex items-center justify-center">
          <AnimatePresence mode="wait">
            {!isConnected ? (
              <motion.div 
                key="idle"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 1.1 }}
                className="flex flex-col items-center gap-8"
              >
                <div className="w-64 h-64 rounded-full border border-[#DED9D4] flex items-center justify-center group relative cursor-pointer" onClick={startStreaming}>
                  <div className="absolute inset-0 bg-[#8C7B6E] rounded-full scale-0 group-hover:scale-100 transition-transform duration-500 opacity-5" />
                  <div className="text-center space-y-2">
                    <History size={48} className="mx-auto text-[#8C7B6E]" />
                  </div>
                </div>
                
                <button 
                  onClick={startStreaming}
                  disabled={isConnecting}
                  className="px-12 py-5 bg-[#1A1613] text-[#FDFCF8] rounded-full font-serif text-xl font-bold hover:bg-[#2D241E] transition-all transform hover:scale-105 shadow-2xl active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isConnecting ? 'Preparing the Classroom...' : 'Start Session with Nandan Sir'}
                </button>
              </motion.div>
            ) : (
              <motion.div 
                key="connected"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="flex flex-col items-center gap-12 w-full"
              >
                {/* Voice Visualization */}
                <div className="flex items-center justify-center gap-3 h-32">
                  {[...Array(12)].map((_, i) => (
                    <motion.div 
                      key={i}
                      animate={{ 
                        height: isMuted ? 4 : [10, 20 + (volume * Math.random()), 10],
                        opacity: isMuted ? 0.3 : 1
                      }}
                      transition={{ 
                        repeat: Infinity, 
                        duration: 0.5, 
                        delay: i * 0.05 
                      }}
                      className="w-2 bg-[#8C7B6E] rounded-full"
                    />
                  ))}
                </div>

                <div className="text-center space-y-2">
                  <div className="flex items-center justify-center gap-2 text-[#8C7B6E] font-bold text-sm uppercase tracking-widest">
                    <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
                    Live Class in Progress
                  </div>
                  <h2 className="text-3xl font-serif italic text-[#1A1613]">"Listen closely, history is speaking..."</h2>
                </div>

                {/* Controls */}
                <div className="flex items-center gap-6">
                  <button 
                    onClick={toggleMute}
                    className={`p-6 rounded-full transition-all ${isMuted ? 'bg-red-50 text-red-500' : 'bg-[#F2F0ED] text-[#1A1613] hover:bg-[#DED9D4]'}`}
                  >
                    {isMuted ? <MicOff size={28} /> : <Mic size={28} />}
                  </button>
                  
                  <button 
                    onClick={stopAudio}
                    className="px-8 py-4 bg-red-600 text-white rounded-full font-bold hover:bg-red-700 transition-all active:scale-95 shadow-lg"
                  >
                    End Session
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Footer info */}
        <footer className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-12 border-t border-[#DED9D4]">
          <div className="flex flex-col items-center gap-2">
            <Clock size={20} className="text-[#8C7B6E]" />
            <h4 className="font-serif font-bold">Timeless Learning</h4>
            <p className="text-sm text-[#8C7B6E]">Lessons from 5000 years of civilization.</p>
          </div>
          <div className="flex flex-col items-center gap-2">
            <Heart size={20} className="text-[#8C7B6E]" />
            <h4 className="font-serif font-bold">Student-Centric</h4>
            <p className="text-sm text-[#8C7B6E]">Personalized guidance, at your own pace.</p>
          </div>
          <div className="flex flex-col items-center gap-2">
            <History size={20} className="text-[#8C7B6E]" />
            <h4 className="font-serif font-bold">Deep Context</h4>
            <p className="text-sm text-[#8C7B6E]">Understanding the why, not just the when.</p>
          </div>
        </footer>
      </motion.div>

      {/* Decorative Border */}
      <div className="fixed top-0 left-0 w-full h-2 bg-[#1A1613]" />
      <div className="fixed bottom-0 left-0 w-full h-2 bg-[#1A1613]" />
    </div>
  );
}
