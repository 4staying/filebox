// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionImage.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useEffect, useRef, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { ImageOff } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useSessionImage } from "../query/sessions";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
// Deleted unused import from ../compat/utils (no remaining references).
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import type { ImageRef } from "../types";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
import { useReaderContext } from "./context";
import { useReaderT } from "./i18n";
import { PathChip } from "./PathChip";
import { SessionImageLightbox } from "./SessionImageLightbox";

/** 离视口多近开始取图（规则 13：进入视口附近才请求） */
const PRELOAD_MARGIN = "200px";

/**
 * 元素是否进入视口附近；进入后保持 true（图片取过就留着）。
 * 没有 IntersectionObserver 的环境直接视为可见。
 */
const useNearViewport = () => {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [near, setNear] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (near) return;
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: PRELOAD_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near] as const;
};

export interface SessionImageProps {
  image: ImageRef;
  alt: string;
  /** thumb：提问贴图缩略图（高 96）；result：工具结果截图（宽随容器、最高 320） */
  variant?: "thumb" | "result";
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}

/** 会话图片：懒加载缩略图，点击开灯箱；失败时本地文件显示路径 chip */
export const SessionImage = memo(function SessionImage({
  image,
  alt,
  variant = "thumb",
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: SessionImageProps) {
  const rt = useReaderT();
  const { providerId, sourcePath, projectDir } = useReaderContext();
  const [ref, near] = useNearViewport();
  const [open, setOpen] = useState(false);
  const { url, error } = useSessionImage(providerId, sourcePath, image, {
    enabled: near,
  });

  // <FILEBOX_SPECIFIC_CODE> Deleted unused Tailwind sizeClass string (inline style is applied directly). // </FILEBOX_SPECIFIC_CODE>

  if (error) {
    if (image.source.kind === "local_file") {
      return (
        <PathChip
          path={image.source.path}
          projectDir={projectDir}
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((style))}/* </FILEBOX_SPECIFIC_CODE> */
        />
      );
    }
    return (
      <span
        role="img"
        aria-label={`${alt} · ${rt("image.failed")}`}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'inline-flex', "height": 96, "width": 128, "flexDirection": 'column', "alignItems": 'center', "justifyContent": 'center', "gap": 4, "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle, "fontSize": 12, "color": c.textMuted}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <ImageOff aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ />
        {rt("image.failed")}
      </span>
    );
  }

  if (!url) {
    return (
      <span
        ref={ref}
        role="img"
        aria-label={alt}
        aria-busy
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'inline-block', "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle}), ...((variant === "thumb" ? {"height": 96, "width": 128} : {"height": 160, "width": '100%', "maxWidth": "420px"})), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
      />
    );
  }

  return (
    <>
      <button
        type="button"
        aria-label={`${rt("image.open")}：${alt}`}
        onClick={() => setOpen(true)}
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'inline-flex', "flexShrink": 0, "overflow": 'hidden', "borderRadius": "8px", "borderWidth": 1, "borderStyle": 'solid', "borderColor": c.border, "background": c.bgSubtle}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */
      >
        <img
          src={url}
          alt={alt}
          loading="lazy"
          decoding="async"
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'block', "width": 'auto', "objectFit": 'cover'}), ...({})})}/* </FILEBOX_SPECIFIC_CODE> */
        />
      </button>
      {open && (
        <SessionImageLightbox
          open={open}
          onOpenChange={setOpen}
          url={url}
          alt={alt}
          mediaType={image.mediaType}
        />
      )}
    </>
  );
});

/** 一组缩略图（提问贴图、结果截图共用） */
export const SessionImageGrid = memo(function SessionImageGrid({
  images,
  variant = "thumb",
  /* <FILEBOX_SPECIFIC_CODE> */ style /* </FILEBOX_SPECIFIC_CODE> */,
}: {
  images: ImageRef[];
  variant?: "thumb" | "result";
  /* <FILEBOX_SPECIFIC_CODE> */ style?: CSSProperties/* </FILEBOX_SPECIFIC_CODE> */
}) {
  const rt = useReaderT();
  if (images.length === 0) return null;
  return (
    <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "flexWrap": 'wrap', "gap": 8}), ...((style))})}/* </FILEBOX_SPECIFIC_CODE> */>
      {images.map((image, index) => (
        <SessionImage
          key={index}
          image={image}
          variant={variant}
          alt={image.alt || rt("image.alt", { index: index + 1 })}
        />
      ))}
    </div>
  );
});
