import { isUserAuthoredReviewComment } from "@t3tools/shared/reviewCommentFormat";

import { formatWorkspaceRelativePath } from "~/filePathDisplay";
import type { MarkdownExtensions } from "~/markdown/wordsHast";

import ChatMarkdown from "../ChatMarkdown";
import type { ReviewCommentPreviewProps } from "../contextPreviews";
import { ReviewCommentCard } from "../ReviewCommentCard";

const USER_MESSAGE_MARKDOWN: MarkdownExtensions = { userMessage: true, leadingWhitespace: true };

export default function UserMessageReviewCommentCard({
  comment,
  workspaceRoot,
  markdownCwd,
  threadRef,
  skills,
}: ReviewCommentPreviewProps) {
  const renderRemark = (body: string) => (
    <ChatMarkdown
      text={body}
      cwd={markdownCwd}
      threadRef={threadRef}
      {...(skills === undefined ? {} : { skills })}
      className="text-foreground"
    />
  );
  const note = !comment.text.trim() ? null : isUserAuthoredReviewComment(comment) ? (
    <div className="wrap-break-word">
      <ChatMarkdown
        text={comment.text}
        cwd={markdownCwd}
        threadRef={threadRef}
        {...(skills === undefined ? {} : { skills })}
        parseRawHtml={false}
        lineBreaks
        extensions={USER_MESSAGE_MARKDOWN}
      />
    </div>
  ) : (
    <div className="whitespace-pre-wrap wrap-break-word">{renderRemark(comment.text.trim())}</div>
  );

  return (
    <ReviewCommentCard
      comment={comment}
      displayPath={formatWorkspaceRelativePath(comment.filePath, workspaceRoot)}
      renderRemark={renderRemark}
      threadRef={threadRef}
      note={note}
    />
  );
}
