import React, { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface ShelfProps {
  title: string;
  children: ReactNode;
  onShowAll?: () => void;
  className?: string;
}

export function Shelf({ title, children, onShowAll, className }: ShelfProps) {
  const headingId = useId();
  const rowRef = useRef<HTMLDivElement | null>(null);

  const [scrollState, setScrollState] = useState<{
    canScroll: boolean;
    canScrollLeft: boolean;
    canScrollRight: boolean;
  }>({
    canScroll: false,
    canScrollLeft: false,
    canScrollRight: false,
  });

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;

    let rafId: number | null = null;

    const measure = () => {
      rafId = null;
      const { scrollLeft, scrollWidth, clientWidth } = el;
      const maxScroll = Math.max(0, scrollWidth - clientWidth);
      const canScroll = maxScroll > 1;
      const canScrollLeft = canScroll && scrollLeft > 1;
      const canScrollRight = canScroll && scrollLeft < maxScroll - 1;

      setScrollState((prev) => {
        if (
          prev.canScroll === canScroll &&
          prev.canScrollLeft === canScrollLeft &&
          prev.canScrollRight === canScrollRight
        ) {
          return prev;
        }
        return { canScroll, canScrollLeft, canScrollRight };
      });
    };

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      let scheduled = true;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        scheduled = false;
        measure();
      });
      if (!scheduled) {
        rafId = null;
      }
    };

    measure();

    el.addEventListener("scroll", scheduleMeasure, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(scheduleMeasure);
      ro.observe(el);
      for (let i = 0; i < el.children.length; i++) {
        ro.observe(el.children[i]);
      }
    }

    window.addEventListener("resize", scheduleMeasure, { passive: true });

    return () => {
      el.removeEventListener("scroll", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      if (ro) ro.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [children]);

  const getScrollStep = (): number => {
    const el = rowRef.current;
    if (!el) return 200;
    const firstCard = (el.querySelector(".catalog-card") || el.firstElementChild) as HTMLElement | null;
    const cardWidth = firstCard && firstCard.offsetWidth > 0 ? firstCard.offsetWidth : 180;
    return Math.max(cardWidth, el.clientWidth - cardWidth);
  };

  const scrollPrev = () => {
    const el = rowRef.current;
    if (!el) return;
    const step = getScrollStep();
    const behavior = prefersReducedMotion() ? "auto" : "smooth";
    el.scrollBy({ left: -step, behavior });
  };

  const scrollNext = () => {
    const el = rowRef.current;
    if (!el) return;
    const step = getScrollStep();
    const behavior = prefersReducedMotion() ? "auto" : "smooth";
    el.scrollBy({ left: step, behavior });
  };

  const { canScroll, canScrollLeft, canScrollRight } = scrollState;

  let fade: "none" | "left" | "right" | "both" = "none";
  if (canScroll) {
    if (canScrollLeft && canScrollRight) {
      fade = "both";
    } else if (canScrollRight) {
      fade = "right";
    } else if (canScrollLeft) {
      fade = "left";
    }
  }

  return (
    <section aria-labelledby={headingId} className={`catalog-shelf${className ? ` ${className}` : ""}`}>
      <div className="catalog-shelf__header">
        <h2 id={headingId}>{title}</h2>
        {canScroll && (
          <div className="catalog-shelf__actions">
            {onShowAll && (
              <button
                className="catalog-shelf__show-all"
                onClick={onShowAll}
                type="button"
              >
                Show all
              </button>
            )}
            <div aria-label={`${title} navigation`} className="catalog-shelf__nav" role="group">
              <button
                aria-label={`Previous ${title}`}
                className="catalog-shelf__arrow"
                disabled={!canScrollLeft}
                onClick={scrollPrev}
                title="Previous"
                type="button"
              >
                <ChevronLeft size={18} />
              </button>
              <button
                aria-label={`Next ${title}`}
                className="catalog-shelf__arrow"
                disabled={!canScrollRight}
                onClick={scrollNext}
                title="Next"
                type="button"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
        )}
      </div>
      <div
        className="catalog-row"
        data-fade={fade}
        data-fade-left={canScrollLeft ? "true" : undefined}
        data-fade-right={canScrollRight ? "true" : undefined}
        ref={rowRef}
      >
        {children}
      </div>
    </section>
  );
}
