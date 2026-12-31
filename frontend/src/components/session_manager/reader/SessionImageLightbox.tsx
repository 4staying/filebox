// Source: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070), path: src/components/sessions/reader/SessionImageLightbox.tsx
/* <FILEBOX_SPECIFIC_CODE> */import type { CSSProperties } from "react";/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { c, radius } from "../../../theme";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
/* <FILEBOX_SPECIFIC_CODE> */// <FILEBOX_SPECIFIC_CODE>
import { mergeStyles } from "../styleUtils";
// </FILEBOX_SPECIFIC_CODE>
/* </FILEBOX_SPECIFIC_CODE> */
import { memo, useState } from "react";
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { Copy, Maximize2, Minimize2, X } from "../icons";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { useTranslation } from "../i18n";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>

// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../ui/dialog";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { HoverTip } from "../ui/hover-tip";
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
import { toast } from "../compat/toast";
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
import { useReaderT } from "./i18n";

const toolButton =
  /* <FILEBOX_SPECIFIC_CODE> */({"display": 'inline-flex', "height": 28, "width": 28, "flexShrink": 0, "alignItems": 'center', "justifyContent": 'center', "borderRadius": radius.sm, "color": c.textSecondary}) as CSSProperties/* </FILEBOX_SPECIFIC_CODE> */;

export interface SessionImageLightboxProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 已加载好的 Blob URL */
  url: string;
  alt: string;
  mediaType?: string;
}

/** 写剪贴板：浏览器普遍只收 image/png，其他格式先经 canvas 转一次 */
const copyImage = async (url: string) => {
  const blob = await fetch(url).then((response) => response.blob());
  let png = blob;
  if (blob.type !== "image/png") {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    png = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error("toBlob"))),
        "image/png",
      ),
    );
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
};

/**
 * 图片灯箱：基于 Dialog（焦点陷阱、Esc 关闭），原图默认适应窗口，可切到 100% 原始大小并滚动查看。
 */
export const SessionImageLightbox = memo(function SessionImageLightbox({
  open,
  onOpenChange,
  url,
  alt,
  mediaType,
}: SessionImageLightboxProps) {
  const { t } = useTranslation();
  const rt = useReaderT();
  const [actualSize, setActualSize] = useState(false);

  const handleCopy = async () => {
    try {
      await copyImage(url);
      toast.success(rt("image.copied"));
    } catch {
      toast.error(t("common.error", { defaultValue: /* <FILEBOX_SPECIFIC_CODE> */ "Error" /* </FILEBOX_SPECIFIC_CODE> */ }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        zIndex="top"
        /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"width": 'fit-content', "maxWidth": "min(92vw,1280px)", "gap": 0, "overflow": 'hidden', "padding": 0})}/* </FILEBOX_SPECIFIC_CODE> */
        onInteractOutside={() => onOpenChange(false)}
      >
        <div /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"display": 'flex', "height": 40, "flexShrink": 0, "alignItems": 'center', "gap": 4, "borderBottomWidth": 1, "borderBottomStyle": 'solid', "borderColor": c.border, "paddingInlineEnd": 6, "paddingInlineStart": 16})}/* </FILEBOX_SPECIFIC_CODE> */>
          <DialogTitle /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"minWidth": 0, "flex": '1 1 0%', "overflow": 'hidden', "textOverflow": 'ellipsis', "whiteSpace": 'nowrap', "fontSize": 13, "fontWeight": 500})}/* </FILEBOX_SPECIFIC_CODE> */>
            {alt}
          </DialogTitle>
          <DialogDescription /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"position": 'absolute', "width": 1, "height": 1, "padding": 0, "margin": -1, "overflow": 'hidden', "whiteSpace": 'nowrap'})}/* </FILEBOX_SPECIFIC_CODE> */>
            {mediaType ?? ""}
          </DialogDescription>
          <HoverTip
            content={actualSize ? rt("image.fit") : rt("image.actualSize")}
          >
            <button
              type="button"
              aria-pressed={actualSize}
              aria-label={actualSize ? rt("image.fit") : rt("image.actualSize")}
              onClick={() => setActualSize((value) => !value)}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((toolButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              {actualSize ? (
                <Minimize2 aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ />
              ) : (
                <Maximize2 aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ />
              )}
            </button>
          </HoverTip>
          <HoverTip content={rt("image.copy")}>
            <button
              type="button"
              aria-label={rt("image.copy")}
              onClick={() => void handleCopy()}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((toolButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <Copy aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 14, "width": 14})}/* </FILEBOX_SPECIFIC_CODE> */ />
            </button>
          </HoverTip>
          <DialogClose asChild>
            <button
              type="button"
              aria-label={rt("image.close")}
              /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles((toolButton))}/* </FILEBOX_SPECIFIC_CODE> */
            >
              <X aria-hidden /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({"height": 16, "width": 16})}/* </FILEBOX_SPECIFIC_CODE> */ />
            </button>
          </DialogClose>
        </div>
        <div
          /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'flex', "maxHeight": "80vh", "minHeight": "160px", "minWidth": "240px", "background": c.bgSubtle}), ...((actualSize ? {"alignItems": 'flex-start', "justifyContent": 'flex-start', "overflow": 'auto'} : {"alignItems": 'center', "justifyContent": 'center', "overflow": 'hidden'}))})}/* </FILEBOX_SPECIFIC_CODE> */
        >
          <img
            src={url}
            alt={alt}
            /* <FILEBOX_SPECIFIC_CODE> */style={mergeStyles({...({"display": 'block'}), ...((actualSize ? {"maxWidth": 'none'} : {"maxHeight": "80vh", "maxWidth": '100%', "objectFit": 'contain'}))})}/* </FILEBOX_SPECIFIC_CODE> */
          />
        </div>
      </DialogContent>
    </Dialog>
  );
});
