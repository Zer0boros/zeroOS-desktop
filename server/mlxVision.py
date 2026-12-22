"""Qwen3-VL image understanding using the pinned local processor and explicit decoder."""
import base64
from io import BytesIO
import json
import re


class QwenVision:
    def __init__(self, directory):
        from mlx_vlm.models.qwen3_vl.language import LanguageModel
        from mlx_vlm.models.qwen3_vl.qwen3_vl import Model
        from mlx_vlm.models.qwen3_vl.processing_qwen3_vl import (
            Qwen3VLProcessor, Qwen3VLImageProcessor, Qwen3VLVideoProcessor, _qwen_vl_image_kwargs, _qwen_vl_video_kwargs)
        from mlx_vlm.utils import load_model, StoppingCriteria
        from transformers.models.qwen2.tokenization_qwen2 import Qwen2Tokenizer
        self.config=json.loads((directory/'config.json').read_bytes())
        if self.config.get('model_type')!='qwen3_vl': raise ValueError('Unsupported Vision model.')
        template=(directory/'chat_template.jinja').read_text()
        tokenizer=Qwen2Tokenizer.from_pretrained(directory,local_files_only=True,trust_remote_code=False)
        tokenizer.chat_template=template
        self.processor=Qwen3VLProcessor(image_processor=Qwen3VLImageProcessor(**_qwen_vl_image_kwargs(directory)),
            video_processor=Qwen3VLVideoProcessor(**_qwen_vl_video_kwargs(directory)),tokenizer=tokenizer,chat_template=template)
        self.model=load_model(directory,strict=True,trust_remote_code=False,local_files_only=True)
        if type(self.model) is not Model or type(self.model.language_model) is not LanguageModel:
            raise ValueError('Unsupported Vision decoder.')
        self.stop=StoppingCriteria(self.model.config.eos_token_id,tokenizer)

    def describe(self,messages,attachments,max_tokens,cancelled):
        import mlx.core as mx
        from contextlib import ExitStack
        from PIL import Image
        from mlx_lm.models.cache import make_prompt_cache
        from mlx_vlm.prompt_utils import apply_chat_template
        from mlx_vlm.utils import prepare_inputs, should_add_special_tokens
        def check():
            if cancelled.is_set(): raise ValueError('Vision request cancelled.')
        check()
        if not isinstance(attachments,list) or not 1<=len(attachments)<=4 or type(max_tokens) is not int or max_tokens<=0:
            raise ValueError('Vision requires one to four images and a positive reply limit.')
        reserve=min(max_tokens,256)
        markers=('<|image_pad|>','<|video_pad|>','<|vision_start|>','<|vision_end|>')
        if not isinstance(messages,list) or any(not isinstance(turn,dict) or not isinstance(turn.get('content'),str)
            or any(marker in turn['content'] for marker in markers) for turn in messages): raise ValueError('Invalid Vision prompt.')
        images=[]
        with ExitStack() as held:
            for attachment in attachments:
                url=attachment.get('dataUrl','') if isinstance(attachment,dict) else ''
                if not isinstance(url,str) or len(url)>12*1024**2: raise ValueError('Vision image exceeds the input limit.')
                match=re.fullmatch(r'data:image/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)',url,re.I)
                if not match: raise ValueError('Unsupported Vision image format.')
                raw=base64.b64decode(match[1],validate=True)
                if not 0<len(raw)<=8*1024**2: raise ValueError('Vision image exceeds the input limit.')
                with Image.open(BytesIO(raw),formats=('PNG','JPEG','WEBP','GIF')) as frame:
                    if frame.width*frame.height>4_000_000 or getattr(frame,'n_frames',1)!=1: raise ValueError('Vision needs a single frame of up to four megapixels.')
                    images.append(held.enter_context(frame.convert('RGB')))
            # Qwen3-VL's own template can label each image in attachment order.
            prompt=apply_chat_template(self.processor,self.config,messages,num_images=len(images),
                                       add_vision_id=len(images)>1,enable_thinking=False)
            values=prepare_inputs(self.processor,images=images,prompts=prompt,image_token_index=self.config['image_token_id'],
                                  add_special_tokens=should_add_special_tokens('qwen3_vl',self.processor))
            ids,pixels,mask,grid=(values[k] for k in ('input_ids','pixel_values','attention_mask','image_grid_thw'))
            if ids.ndim!=2 or ids.shape[0]!=1 or grid.shape!=(len(images),3) or pixels.shape[0]<=0 or mask.shape!=ids.shape:
                raise ValueError('Unexpected Vision input shape.')
            limit=min(self.model.config.text_config.max_position_embeddings,32768)
            if ids.shape[1]+reserve>limit: raise ValueError('Vision input exceeds the model context.')
            language=self.model.language_model
            positions,offsets=language.get_rope_index(ids,grid,None,mask)
            mx.eval(positions,offsets)
            first=ids.shape[1]+int(offsets.item())
            if int(positions.min().item())<0 or first!=int(positions.max().item())+1 or first+reserve>limit:
                raise ValueError('Vision positions exceed the model context.')
            check()
            cache=make_prompt_cache(language)
            embedded=self.model.get_input_embeddings(ids,pixels,mask=mask,image_grid_thw=grid)
            if (any(int(item.offset)!=0 for item in cache) or embedded.inputs_embeds.shape[:2]!=ids.shape
                or not mx.array_equal(embedded.position_ids,positions).item() or not mx.array_equal(embedded.rope_deltas,offsets).item()):
                raise ValueError('Vision inputs changed before generation.')
            check()
            output=language(ids,inputs_embeds=embedded.inputs_embeds,cache=cache,position_ids=positions,rope_deltas=offsets,
                            visual_pos_masks=embedded.visual_pos_masks,deepstack_visual_embeds=embedded.deepstack_visual_embeds)
            tokens=[]
            for index in range(reserve):
                check()
                token=int(mx.argmax(output.logits[0,-1]).item())
                if self.stop(token): break
                tokens.append(token)
                if index+1<reserve:
                    output=language(mx.array([[token]],dtype=ids.dtype),cache=cache,
                                    position_ids=mx.full((3,1,1),first+index,dtype=positions.dtype))
            check()
            return self.processor.tokenizer.decode(tokens,skip_special_tokens=True),ids.shape[1],len(tokens)
