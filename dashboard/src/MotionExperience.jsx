import React from "react";
import { MotionConfig, motion, useMotionTemplate, useMotionValue, useScroll, useSpring, useTransform } from "framer-motion";

export function MotionExperience({ children }) {
  const { scrollYProgress } = useScroll();
  const progress = useSpring(scrollYProgress, { stiffness: 110, damping: 28, restDelta: 0.001 });
  const gridY = useTransform(scrollYProgress, [0, 1], [0, 230]);
  const apertureY = useTransform(scrollYProgress, [0, 1], [0, -145]);
  const cursorX = useMotionValue(-600);
  const cursorY = useMotionValue(-600);
  const smoothX = useSpring(cursorX, { stiffness: 130, damping: 24, mass: 0.45 });
  const smoothY = useSpring(cursorY, { stiffness: 130, damping: 24, mass: 0.45 });
  const spotlight = useMotionTemplate(["radial-gradient(520px circle at ", "px ", "px, rgba(245,158,11,.075), transparent 72%)"], smoothX, smoothY);
  const move = (event) => { cursorX.set(event.clientX); cursorY.set(event.clientY); };

  return (
    <MotionConfig reducedMotion="user">
      <div className="motion-experience" onMouseMove={move}>
        <motion.div className="scroll-progress" style={{ scaleX: progress }} />
        <motion.div className="architecture-grid" style={{ y: gridY }} aria-hidden="true" />
        <motion.div className="aperture-geometry" style={{ y: apertureY }} aria-hidden="true"><i /><i /><i /></motion.div>
        <motion.div className="cursor-spotlight" style={{ background: spotlight }} aria-hidden="true" />
        {children}
      </div>
    </MotionConfig>
  );
}

export function Reveal({ children, className = "", delay = 0 }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y: 28 }} whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.16 }} transition={{ duration: 0.72, delay, ease: [0.22, 1, 0.36, 1] }}>
      {children}
    </motion.div>
  );
}
